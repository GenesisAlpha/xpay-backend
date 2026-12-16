import { Router, type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import prisma from '../../core/prisma';
import { authMiddleware, requireAdmin, type AuthRequest } from '../../middleware/auth.middleware';

const router = Router();
const uid = z.uuid();
const short = z.string().trim().min(1).max(200);
const railsByCurrency: Record<string, readonly string[]> = {
  EUR: ['eur_iban'],
  GBP: ['gbp_iban'],
  BRL: ['pix_brl'],
  USDT: ['usdt_erc20', 'usdt_trc20', 'usdt_solana', 'usdt'],
  BTC: ['btc_bitcoin']
};
const nonPolygonNetwork = short.refine(v => !/polygon|matic/i.test(v), 'POLYGON_EXCLUDED');
const approvedConfig = z.discriminatedUnion('rail',[
 z.strictObject({rail:z.literal('eur_iban'),approved:z.literal(true),beneficiary:short,iban:z.string().regex(/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/),bic:short.optional(),bank:short.optional()}),
 z.strictObject({rail:z.literal('gbp_iban'),approved:z.literal(true),beneficiary:short,iban:z.string().regex(/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/),bic:short.optional(),bank:short.optional()}),
 z.strictObject({rail:z.literal('pix_brl'),approved:z.literal(true),beneficiary:short,pixKey:short,pixCopyPaste:z.string().min(1).max(600).optional()}),
 z.strictObject({rail:z.literal('usdt_erc20'),approved:z.literal(true),beneficiary:short,network:z.literal('Ethereum'),address:z.string().regex(/^0x[0-9a-fA-F]{40}$/),asset:z.literal('USDT')}),
 z.strictObject({rail:z.literal('usdt_trc20'),approved:z.literal(true),beneficiary:short,network:z.literal('TRON'),address:z.string().regex(/^T[1-9A-HJ-NP-Za-km-z]{33}$/),asset:z.literal('USDT')}),
 z.strictObject({rail:z.literal('usdt_solana'),approved:z.literal(true),beneficiary:short,network:z.literal('Solana'),address:z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),asset:z.literal('USDT')}),
 z.strictObject({rail:z.literal('btc_bitcoin'),approved:z.literal(true),beneficiary:short,network:z.literal('Bitcoin'),address:z.string().regex(/^(bc1|[13])[a-zA-HJ-NP-Z0-9]{25,62}$/),asset:z.literal('BTC')}),
 z.strictObject({rail:z.literal('usdt'),approved:z.literal(true),beneficiary:short,network:nonPolygonNetwork,address:short,asset:z.literal('USDT')})
]);
const err = (res:any,status:number,code:string)=>res.status(status).json({success:false,error:{code}});
function paymentsEnabled(){return process.env.XPAY_MARKETPLACE_PAYMENT_ENABLED==='true';}
router.get('/requests/:id/payment',authMiddleware,async(req:AuthRequest,res)=>{
 const row=await prisma.marketplaceRequest.findFirst({where:{id:uid.parse(req.params.id),merchantId:req.merchantId!}});
 if(!row)return err(res,404,'REQUEST_NOT_FOUND');
 const order=row.billingOrderId?await prisma.platformBillingOrder.findFirst({where:{id:row.billingOrderId,merchantId:req.merchantId!},select:{state:true,orderReference:true,quoteExpiry:true,currency:true,amount:true}}):null;
 const payable=paymentsEnabled()&&order?.state==='awaiting_payment'&&!!order.quoteExpiry&&order.quoteExpiry>new Date();
 return res.json({success:true,data:{requestStatus:row.status,fulfilledAt:row.fulfilledAt,order,paymentInstructions:payable?row.paymentInstructions:null,payable}});
});
// Review is separate. Only a DB-verified administrator can issue an approved service quote.
// License offers remain inquiry-only until the route/entitlement and paid grant engine is homologated.
router.post('/admin/requests/:id/payment',authMiddleware,requireAdmin,async(req:AuthRequest,res)=>{
 if(!paymentsEnabled())return err(res,503,'PAYMENT_DISABLED');
 const id=uid.parse(req.params.id);const bodyInput=z.strictObject({rail:z.enum(['eur_iban','gbp_iban','pix_brl','usdt_erc20','usdt_trc20','usdt_solana','btc_bitcoin','usdt']).optional()}).parse(req.body??{});
 const row=await prisma.marketplaceRequest.findUnique({where:{id}});
 if(!row||row.status!=='APPROVED')return err(res,409,'REVIEW_REQUIRED');
 if(row.billingOrderId)return res.json({success:true,data:{id:row.billingOrderId}});
 const snap=z.object({kind:z.literal('SERVICE'),title:short,termsVersion:short}).safeParse(row.offerSnapshot);
 if(!snap.success)return err(res,409,'SERVICE_ONLY');
 const cur=z.enum(['EUR','GBP','BRL','USDT','BTC']).parse(row.currency);
 const allowedRails=railsByCurrency[cur]??[];
 if(bodyInput.rail&&!allowedRails.includes(bodyInput.rail))return err(res,400,'RAIL_CURRENCY_MISMATCH');
 const targetRails=bodyInput.rail?[bodyInput.rail]:[...allowedRails];
 const rail=await prisma.platformBillingRail.findFirst({where:{rail:{in:targetRails},isActive:true}});
 if(!rail)return err(res,409,'RAIL_NOT_CONFIGURED');
 const config=approvedConfig.safeParse((rail.configJson as Record<string,unknown>)?.marketplacePayment);
 if(!config.success||config.data.rail!==rail.rail)return err(res,409,'BENEFICIARY_NOT_APPROVED');
 const {approved:_approved,...instructions}=config.data;
 try{
 const data=await prisma.$transaction(async tx=>{
 const locked=await tx.marketplaceRequest.updateMany({where:{id,status:'APPROVED',billingOrderId:null},data:{paymentInstructions:instructions}});
 if(locked.count!==1)throw new Error('ORDER_ALREADY_ISSUED');
 const order=await tx.platformBillingOrder.create({data:{merchantId:row.merchantId,railId:rail.id,orderReference:'XPAY-MKT-'+id,amount:row.amountMinor,currency:cur,entitlementSnapshot:{kind:'MARKETPLACE_SERVICE',requestId:id,termsVersion:snap.data.termsVersion},idempotencyKey:'marketplace:'+id,state:'awaiting_payment',quoteExpiry:new Date(Date.now()+86400000)}});
 await tx.marketplaceRequest.update({where:{id},data:{billingOrderId:order.id}});
 return {id:order.id,orderReference:order.orderReference,quoteExpiry:order.quoteExpiry};
 });return res.status(201).json({success:true,data});
 }catch(e:any){if(e?.code==='P2002'||e?.message==='ORDER_ALREADY_ISSUED')return err(res,409,'ORDER_ALREADY_ISSUED');throw e;}
});
router.post('/requests/:id/declare-payment',authMiddleware,async(req:AuthRequest,res)=>{
 if(!paymentsEnabled())return err(res,503,'PAYMENT_DISABLED');
 const id=uid.parse(req.params.id),{reference}=z.strictObject({reference:short}).parse(req.body);
 const row=await prisma.marketplaceRequest.findFirst({where:{id,merchantId:req.merchantId!}});
 if(!row?.billingOrderId)return err(res,409,'ORDER_NOT_ISSUED');
 const orderId=row.billingOrderId;
 const result=await prisma.$transaction(async tx=>{
 const claim=await tx.platformBillingOrder.updateMany({where:{id:orderId,merchantId:req.merchantId!,state:'awaiting_payment',quoteExpiry:{gt:new Date()}},data:{state:'payment_declared',paymentDeclaredAt:new Date()}});
 if(!claim.count)return false;
 await tx.marketplaceRequest.update({where:{id},data:{paymentReference:reference}});
 await tx.notificationOutbox.create({data:{channel:'telegram',recipientRef:'XPAY_BILLING_OPERATIONS',payload:{type:'marketplace_payment_declared',requestId:id,orderId,amountMinor:row.amountMinor,currency:row.currency},idempotencyKey:'marketplace-declared:'+id,status:'pending'}});
 return true;
 });
 if(!result)return err(res,409,'ORDER_NOT_PAYABLE');
 res.json({success:true,data:{state:'payment_declared'}});
});
// No email/screenshot alone. Human reconciles an independent receipt before this action.
// The actual receiving rail and transaction identity are required and cannot be reused.
router.post('/admin/requests/:id/verify-payment',authMiddleware,requireAdmin,async(req:AuthRequest,res)=>{
 if(!paymentsEnabled())return err(res,503,'PAYMENT_DISABLED');
 const id=uid.parse(req.params.id);
 const input=z.strictObject({externalReceiptId:short,evidenceRef:short,amountMinor:z.number().int().positive(),currency:z.enum(['EUR','BRL','USDT']),confirmedReceived:z.literal(true)}).parse(req.body);
 const row=await prisma.marketplaceRequest.findUnique({where:{id}});
 if(!row?.billingOrderId||row.amountMinor!==input.amountMinor||row.currency!==input.currency)return err(res,409,'RECEIPT_MISMATCH');
 const order=await prisma.platformBillingOrder.findUnique({where:{id:row.billingOrderId}});
 if(!order||!order.railId||!order.amount.equals(input.amountMinor)||order.currency!==input.currency||order.state!=='payment_declared'||(order.entitlementSnapshot as Record<string,unknown>)?.kind!=='MARKETPLACE_SERVICE')return err(res,409,'REVIEW_REQUIRED');
 const receiptKey=order.railId+':'+input.externalReceiptId.trim();
 try{
 const result=await prisma.$transaction(async tx=>{
 const claim=await tx.platformBillingOrder.updateMany({where:{id:order.id,state:'payment_declared'},data:{state:'payment_verified',paymentConfirmedAt:new Date(),paymentVerifiedAt:new Date(),approvedBy:req.merchantId!,approvedAt:new Date(),evidenceRef:input.evidenceRef}});
 if(claim.count!==1)return false;
 await tx.marketplaceRequest.update({where:{id},data:{receiptKey}});
 return true;
 });if(!result)return err(res,409,'ALREADY_REVIEWED');
 }catch(e:any){if(e?.code==='P2002')return err(res,409,'RECEIPT_ALREADY_USED');throw e;}
 return res.json({success:true,data:{state:'payment_verified'}});
});
router.post('/admin/requests/:id/fulfill',authMiddleware,requireAdmin,async(req,res)=>{
 const id=uid.parse(req.params.id);
 const row=await prisma.marketplaceRequest.findUnique({where:{id}});
 if(!row?.billingOrderId||!row.receiptKey)return err(res,409,'PAYMENT_REQUIRED');
 const result=await prisma.$transaction(async tx=>{
 const claim=await tx.platformBillingOrder.updateMany({where:{id:row.billingOrderId!,state:'payment_verified'},data:{state:'active'}});
 if(!claim.count)return false;
 await tx.marketplaceRequest.update({where:{id},data:{fulfilledAt:new Date()}});
 return true;
 });if(!result)return err(res,409,'INVALID_STATE');
 return res.json({success:true,data:{state:'fulfilled'}});
});
const onError:ErrorRequestHandler=(error,_req,res,_next)=>{res.status(error instanceof z.ZodError?400:500).json({success:false,error:{code:error instanceof z.ZodError?'INVALID_REQUEST':'MARKETPLACE_PAYMENT_ERROR'}});};
router.get('/admin/rails',authMiddleware,requireAdmin,async(_req,res)=>{
 const rows=await prisma.platformBillingRail.findMany({orderBy:{rail:'asc'},take:50});
 return res.json({success:true,data:{supportedV3Rails:['eur_iban','gbp_iban','pix_brl','usdt_erc20','usdt_trc20','usdt_solana','btc_bitcoin'],excludedNetworks:['Polygon'],rails:rows.map(r=>({id:r.id,rail:r.rail,beneficiaryRef:r.beneficiaryRef,isActive:r.isActive,marketplacePayment:(r.configJson as Record<string,unknown>)?.marketplacePayment??null,updatedAt:r.updatedAt}))}});
});
router.put('/admin/rails/:rail',authMiddleware,requireAdmin,async(req,res)=>{
 const railCode=z.enum(['eur_iban','gbp_iban','pix_brl','usdt_erc20','usdt_trc20','usdt_solana','btc_bitcoin']).parse(req.params.rail);
 const input=z.strictObject({beneficiaryRef:short,isActive:z.boolean().default(false),marketplacePayment:approvedConfig}).parse(req.body);
 if(input.marketplacePayment.rail!==railCode)return err(res,400,'RAIL_MISMATCH');
 const existing=await prisma.platformBillingRail.findUnique({where:{rail:railCode}});
 const prevCfg=(existing?.configJson&&typeof existing.configJson==='object'?existing.configJson:{}) as Record<string,unknown>;
 const nextCfg={...prevCfg,marketplacePayment:input.marketplacePayment};
 const saved=await prisma.platformBillingRail.upsert({where:{rail:railCode},create:{rail:railCode,beneficiaryRef:input.beneficiaryRef,isActive:input.isActive,configJson:nextCfg},update:{beneficiaryRef:input.beneficiaryRef,isActive:input.isActive,configJson:nextCfg}});
 return res.json({success:true,data:{id:saved.id,rail:saved.rail,beneficiaryRef:saved.beneficiaryRef,isActive:saved.isActive,marketplacePayment:input.marketplacePayment,updatedAt:saved.updatedAt}});
});
router.use(onError);
export default router;

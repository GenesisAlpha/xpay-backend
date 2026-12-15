import { Router, type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import prisma from '../../core/prisma';
import { authMiddleware, requireAdmin, type AuthRequest } from '../../middleware/auth.middleware';
import billingRoutes from './marketplace-billing.routes';
const router=Router();
const slug=z.string().regex(/^[a-z0-9-]{1,60}$/);
const currency=z.enum(['EUR','BRL','USDT']);
const prices=z.array(z.strictObject({currency,amountMinor:z.number().int().positive().max(100000000)})).min(1).max(3).refine(p=>new Set(p.map(x=>x.currency)).size===p.length);
const inputSchema=z.strictObject({offerSlug:slug,currency,idempotencyKey:z.uuid()});
router.use((_req,res,next)=>{if(process.env.XPAY_MARKETPLACE_ENABLED!=='true')return res.status(503).json({success:false,error:{code:'MARKETPLACE_DISABLED'}});next();});
router.get('/catalog',async(_req,res)=>{res.setHeader('Cache-Control','no-store');res.json({success:true,data:await prisma.marketplaceOffer.findMany({where:{status:'PUBLISHED'},orderBy:{slug:'asc'},take:100})});});
router.post('/requests',authMiddleware,async(req:AuthRequest,res)=>{
 const input=inputSchema.parse(req.body);const merchantId=req.merchantId!;
 const key={merchantId_idempotencyKey:{merchantId,idempotencyKey:input.idempotencyKey}};
 const existing=await prisma.marketplaceRequest.findUnique({where:key});
 if(existing){if(existing.offerSlug!==input.offerSlug||existing.currency!==input.currency)return res.status(409).json({success:false,error:{code:'IDEMPOTENCY_MISMATCH'}});return res.json({success:true,data:existing});}
 const offer=await prisma.marketplaceOffer.findFirst({where:{slug:input.offerSlug,status:'PUBLISHED'}});
 if(!offer)return res.status(404).json({success:false,error:{code:'OFFER_UNAVAILABLE'}});
 const price=prices.parse(offer.prices).find(p=>p.currency===input.currency);
 if(!price)return res.status(400).json({success:false,error:{code:'CURRENCY_UNAVAILABLE'}});
 try{const data=await prisma.marketplaceRequest.create({data:{merchantId,offerSlug:offer.slug,offerSnapshot:{slug:offer.slug,kind:offer.kind,title:offer.title,termsVersion:offer.termsVersion,prices:prices.parse(offer.prices)},currency:price.currency,amountMinor:price.amountMinor,idempotencyKey:input.idempotencyKey}});return res.status(201).json({success:true,data});}
 catch(error:any){if(error?.code==='P2002'){const row=await prisma.marketplaceRequest.findUnique({where:key});if(row&&row.offerSlug===input.offerSlug&&row.currency===input.currency)return res.json({success:true,data:row});return res.status(409).json({success:false,error:{code:'IDEMPOTENCY_MISMATCH'}});}throw error;}
});
router.get('/requests',authMiddleware,async(req:AuthRequest,res)=>{res.json({success:true,data:await prisma.marketplaceRequest.findMany({where:{merchantId:req.merchantId!},select:{id:true,offerSlug:true,status:true,currency:true,amountMinor:true,createdAt:true,fulfilledAt:true},orderBy:{createdAt:'desc'},take:100})});});
router.get('/admin/catalog',authMiddleware,requireAdmin,async(_req,res)=>{res.json({success:true,data:await prisma.marketplaceOffer.findMany({take:100,orderBy:{slug:'asc'}})});});
router.put('/admin/catalog/:slug',authMiddleware,requireAdmin,async(req,res)=>{
 const code=slug.parse(req.params.slug);const input=z.strictObject({kind:z.enum(['SERVICE','LICENSE']),label:z.string().min(1).max(100),title:z.string().min(1).max(160),description:z.string().min(1).max(2000),prices,status:z.enum(['DRAFT','PUBLISHED','ARCHIVED']),termsVersion:z.string().min(1).max(80)}).parse(req.body);
 res.json({success:true,data:await prisma.marketplaceOffer.upsert({where:{slug:code},create:{slug:code,...input},update:input})});
});
router.get('/admin/requests',authMiddleware,requireAdmin,async(_req,res)=>{res.json({success:true,data:await prisma.marketplaceRequest.findMany({take:100,orderBy:{createdAt:'desc'},include:{billingOrder:{select:{state:true,orderReference:true,quoteExpiry:true}}}})});});
router.patch('/admin/requests/:id',authMiddleware,requireAdmin,async(req,res)=>{
 const id=z.uuid().parse(req.params.id);const input=z.strictObject({status:z.enum(['REVIEWING','APPROVED','DECLINED','CANCELLED'])}).parse(req.body);
 const result=await prisma.marketplaceRequest.updateMany({where:{id,status:{in:['REQUESTED','REVIEWING']}},data:{status:input.status}});if(result.count!==1)return res.status(409).json({success:false,error:{code:'INVALID_TRANSITION'}});
 res.json({success:true,data:await prisma.marketplaceRequest.findUnique({where:{id}})});
});
router.use(billingRoutes);
const onError:ErrorRequestHandler=(error,_req,res,_next)=>{res.status(error instanceof z.ZodError?400:500).json({success:false,error:{code:error instanceof z.ZodError?'INVALID_REQUEST':'MARKETPLACE_ERROR'}});};router.use(onError);
export default router;

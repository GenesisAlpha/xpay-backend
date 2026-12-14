DELETE FROM platform_billing_orders;
DELETE FROM commercial_licenses;
DELETE FROM license_scopes;
DELETE FROM risk_holds;
DELETE FROM risk_cases;
DELETE FROM stores WHERE store_code = 'TEST-STORE';
DELETE FROM merchants WHERE email LIKE '%@example.test';
DELETE FROM platform_billing_rails WHERE rail = 'pix_brl';

-- Assessly no longer enforces plans or subscriptions. Keep historical rows
-- intact because payments reference subscriptions and subscriptions reference users.
-- Apply after taking a normal database backup. This migration is repeatable.
START TRANSACTION;

UPDATE platform_plans SET is_active=0 WHERE is_active<>0;
UPDATE subscriptions SET status='cancelled' WHERE status IN ('active','trialing');

COMMIT;

-- Do not drop payments, subscriptions, platform_plans, or ai_usage here.
-- They contain historical/account-linked data; application routes no longer read them.

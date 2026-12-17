-- Explicit local fixtures; these do not implement agent publication or AI generation.
BEGIN;
UPDATE accounts SET company_name='Учебная компания' WHERE id='__ACCOUNT_ID__' AND company_name IS NULL;
INSERT INTO agents(id,account_id,name,public_id,status,published_config_revision,knowledge_revision,active_knowledge_revision)
VALUES('00000000-0000-4000-8000-000000000301','__ACCOUNT_ID__','Учебный проект','demo-go-faq','published',1,1,1)
ON CONFLICT(id) DO NOTHING;
UPDATE widget_configs SET published=draft WHERE agent_id='00000000-0000-4000-8000-000000000301' AND account_id='__ACCOUNT_ID__' AND published='{}'::jsonb;
INSERT INTO widget_allowed_origins(account_id,agent_id,origin)
VALUES('__ACCOUNT_ID__','00000000-0000-4000-8000-000000000301','__CABINET_ORIGIN__')
ON CONFLICT DO NOTHING;
INSERT INTO conversations(id,account_id,agent_id,visitor_id)
VALUES('00000000-0000-4000-8000-000000000401','__ACCOUNT_ID__','00000000-0000-4000-8000-000000000301','local-fixture-visitor')
ON CONFLICT DO NOTHING;
INSERT INTO messages(id,account_id,agent_id,conversation_id,question,answer,status)
VALUES('00000000-0000-4000-8000-000000000402','__ACCOUNT_ID__','00000000-0000-4000-8000-000000000301',
 '00000000-0000-4000-8000-000000000401','Учебный вопрос о доставке','Информации в базе знаний недостаточно.','no_answer')
ON CONFLICT DO NOTHING;
INSERT INTO visitor_contact_requests(id,account_id,agent_id,visitor_id,conversation_id,message_id,contact,consent_version,created_at,contact_expires_at)
VALUES('00000000-0000-4000-8000-000000000501','__ACCOUNT_ID__','00000000-0000-4000-8000-000000000301',
 'local-fixture-visitor','00000000-0000-4000-8000-000000000401','00000000-0000-4000-8000-000000000402',
 'visitor@example.com','v1',statement_timestamp(),statement_timestamp()+interval '720 hours')
ON CONFLICT DO NOTHING;
COMMIT;

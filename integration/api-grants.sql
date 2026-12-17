-- Local integration grants for backend dev 8a27091 (schema 20).
BEGIN;
GRANT SELECT, INSERT ON public.users, public.accounts, public.account_members TO faq_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sessions TO faq_api;
REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_events FROM faq_api;
GRANT SELECT, INSERT ON public.audit_events TO faq_api;
REVOKE UPDATE, DELETE, TRUNCATE ON public.trial_bootstrap_intents FROM faq_api;
GRANT INSERT ON public.trial_bootstrap_intents TO faq_api;
GRANT EXECUTE ON FUNCTION public.grant_trial_quota(uuid,uuid,integer,integer) TO faq_api;
GRANT SELECT ON public.quota_packages, public.quota_allocations, public.quota_reservations, public.quota_usage_events TO faq_api;
GRANT SELECT ON public.package_requests TO faq_api;
GRANT INSERT (id, account_id, requested_by, package_id, request_count, key_hash)
  ON public.package_requests TO faq_api;
GRANT EXECUTE ON FUNCTION public.lock_package_request_member(uuid,uuid),
  public.cancel_package_request(uuid,uuid) TO faq_api;
GRANT EXECUTE ON FUNCTION public.decide_package_request(uuid,uuid,uuid,bytea,text,text,text,text,text,uuid)
  TO faq_api;
GRANT SELECT ON public.support_tickets TO faq_api;
GRANT SELECT (ticket_id, position, status, changed_at) ON public.support_ticket_history TO faq_api;
GRANT EXECUTE ON FUNCTION public.create_support_ticket(uuid,uuid,bytea,uuid,uuid,text,text,text),
  public.change_support_ticket_status(uuid,uuid,bytea,uuid,uuid,text) TO faq_api;
GRANT SELECT, INSERT, UPDATE ON public.agents, public.agent_operations TO faq_api;
GRANT SELECT (account_id, agent_id, draft), UPDATE (draft) ON public.widget_configs TO faq_api;
GRANT INSERT ON public.agent_cleanup_requests TO faq_api;
GRANT SELECT, INSERT ON public.conversations, public.messages, public.ai_requests TO faq_api;
GRANT EXECUTE ON FUNCTION public.lock_chat_write(uuid,uuid,uuid,uuid) TO faq_api;
GRANT INSERT ON public.quota_reservations, public.quota_usage_events TO faq_api;
GRANT UPDATE (state, finalized_at) ON public.quota_reservations TO faq_api;
GRANT UPDATE (state, result) ON public.ai_requests TO faq_api;
GRANT UPDATE (status, answer) ON public.messages TO faq_api;
GRANT SELECT, INSERT ON public.visitor_contact_requests TO faq_api;
GRANT UPDATE (status) ON public.visitor_contact_requests TO faq_api;
GRANT SELECT, INSERT ON public.visitor_contact_create_replays, public.visitor_contact_status_replays TO faq_api;
GRANT SELECT ON public.widget_allowed_origins TO faq_api;
GRANT SELECT, INSERT ON public.widget_sessions TO faq_api;
GRANT SELECT (published) ON public.widget_configs TO faq_api;
GRANT EXECUTE ON FUNCTION public.purge_expired_widget_sessions(),
  public.purge_expired_visitor_contacts(), public.lock_active_widget_session(bytea,uuid) TO faq_api;
GRANT SELECT, INSERT, UPDATE ON public.documents, public.document_versions, public.document_operations, public.jobs, public.job_outbox TO faq_api;
GRANT SELECT ON public.visible_document_versions TO faq_api;
GRANT SELECT, INSERT, DELETE ON public.document_originals TO faq_api;
GRANT SELECT, INSERT ON public.document_index_chunks, public.job_inbox, public.message_sources TO faq_api;
GRANT SELECT ON public.job_outbox_messages TO faq_api;
COMMIT;

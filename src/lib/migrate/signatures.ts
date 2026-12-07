// What each migration leaves behind in the database. Used ONLY by the one-time baseline (see baseline.ts) to
// recognise migrations that production already has. Pick objects that exist only because of that migration.
//
// Add one for every new migration (tests/migrate-db.test.ts fails if a migration has none, and checks each signature
// against a real database built by the runner, so a wrong name is caught).
export type Signature = { tables?: string[]; columns?: string[]; indexes?: string[]; views?: string[] };

export const SIGNATURES: Record<string, Signature> = {
  "001_schema": { tables: ["users", "login_tokens", "sessions", "customers", "jobs", "scopes", "documents", "payments"] },
  "002_scope_builder": { columns: ["scopes.cost_cents", "scopes.target_margin_bps", "scope_items.kind", "scope_items.sort_order"] },
  "003_contracts": { tables: ["contract_signatures"], columns: ["documents.file_data", "documents.unsigned_sha256"], indexes: ["one_live_contract"] },
  "004_payments": { columns: ["payments.voided_at", "payments.check_photo_data", "payments.reference"], indexes: ["payments_job_idx"] },
  "005_leads": { columns: ["customers.phone_digits", "jobs.needs_review", "jobs.created_by"], indexes: ["customers_phone_digits_idx"] },
  "006_commission": {
    tables: ["commission_settings", "commission_runs", "commission_draw_applications"],
    columns: ["commission_payouts.kind", "commission_payouts.run_id", "commission_draws.applied_cents"],
    indexes: ["one_earned_per_payment", "one_reversal_per_payment", "commission_unpaid_idx"],
  },
  "007_reports": { views: ["source_performance"], indexes: ["job_stage_history_stage_idx"] },
  "008_scope_divisions": { columns: ["scopes.division"], indexes: ["one_selected_scope_per_division"] },
  "009_production": {
    tables: ["production_trades", "production_events"], columns: ["jobs.materials_ordered_at", "jobs.po_reference"],
    indexes: ["production_trades_crew_idx", "production_events_job_idx"],
  },
  "010_companycam": { columns: ["jobs.companycam_project_id", "jobs.companycam_status", "jobs.companycam_next_attempt_at"], indexes: ["jobs_companycam_project_idx"] },
  "011_closeout_invoicing": { tables: ["invoices"], columns: ["punchlist_items.division", "punchlist_items.sort_order"], indexes: ["invoices_one_live_idx", "punchlist_items_job_idx"] },
  "012_measurements": { tables: ["job_measurements", "integration_credentials"], indexes: ["job_measurements_job_idx"] },
  "013_roofing_assemblies": { tables: ["roofing_assembly_lines"], columns: ["scope_items.unit"] },
  "014_work_orders": { tables: ["work_orders", "work_order_lines"], indexes: ["work_order_lines_order_idx"] },
  "015_audit_log": { tables: ["audit_log"], indexes: ["audit_log_at_idx", "audit_log_entity_idx"] },
  "016_rate_limits": { tables: ["rate_limits"], indexes: ["rate_limits_reset_idx"] },
  "017_pruett_sync": { tables: ["pruett_sync_runs", "product_price_history"], columns: ["products.cost_cents", "products.active", "products.source"], indexes: ["pruett_sync_runs_started_idx", "product_price_history_product_idx"] },
  "018_estimator_goal": { columns: ["users.monthly_goal_cents"] },
  "020_job_type_unconfirmed": { columns: ["jobs.job_type_unconfirmed"] },
  "021_queues_and_punch_complete": { tables: ["depreciation_followups"], columns: ["jobs.punchlist_completed_at", "jobs.punchlist_completed_by"], indexes: ["depreciation_followups_job_idx"] },
  "022_aerial_estimates": { tables: ["property_aerial_estimates", "aerial_settings"] },
  "023_hover_link": { columns: ["jobs.hover_job_id", "jobs.hover_status", "jobs.hover_web_url"], indexes: ["jobs_hover_job_id_key"] },
  "028_hover_assignee": { columns: ["jobs.hover_assigned_to"] },
  "029_scope_templates": {
    tables: ["scope_templates", "scope_template_lines"], columns: ["scope_items.auto_spec", "scope_items.qty_manual"],
    indexes: ["scope_templates_one_ballpark", "scope_template_lines_template_idx"],
  },
  "030_xactimate_import": {
    tables: ["xactimate_estimates", "xactimate_lines", "xactimate_mappings", "xactimate_section_trades"],
    columns: ["scopes.pricing", "scopes.xactimate_estimate_id", "supplements.estimate_id"],
    indexes: ["xactimate_estimates_job_idx", "xactimate_lines_estimate_idx"],
  },
  "031_template_packages": {
    tables: ["template_packages", "template_package_items"],
    indexes: ["template_package_items_one_per_trade", "template_package_items_template_idx"],
  },
  "032_product_families": {
    tables: ["product_families", "material_list_overrides"],
    columns: ["products.family_id", "scope_items.family_id", "scope_template_lines.family_id", "scope_items.picked_product_id", "scope_items.picked_by", "scope_items.picked_at"],
    indexes: ["product_families_name_key", "products_family_idx"],
  },
  "027_aerial_pin": { columns: ["property_aerial_estimates.pin_lat", "property_aerial_estimates.pin_lng", "property_aerial_estimates.pinned_by", "property_aerial_estimates.pinned_at"] },
  "026_invites": { columns: ["users.invite_sent_at", "users.invite_error"] },
  "025_roofus_greeting": { columns: ["users.roofus_greeted_on", "users.roofus_voice"] },
};

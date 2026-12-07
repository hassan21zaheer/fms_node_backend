/**
 * Complete FMS schema in one migration (consolidates the 25 Laravel migrations).
 *
 * Differences from the Laravel database, all deliberate:
 *  - Roles use three small tables (roles, permissions, role_has_permissions) and users.role
 *    instead of Spatie's polymorphic model_has_roles.
 *  - API tokens live in api_tokens (sha-256 hashed) instead of Sanctum's personal_access_tokens.
 *  - No sessions / cache / jobs tables: Node does not need them (alert emails and the weekly
 *    summary run in-process).
 */

const ts = (t, knex) => {
  t.timestamp('created_at').nullable().defaultTo(null);
  t.timestamp('updated_at').nullable().defaultTo(null);
};

const id = (t) => t.bigIncrements('id');
const ref = (t, col, table, { nullable = false, onDelete = 'CASCADE' } = {}) => {
  const c = t.bigInteger(col).unsigned();
  if (nullable) c.nullable();
  else c.notNullable();
  t.foreign(col).references('id').inTable(table).onDelete(onDelete);
};

exports.up = async (knex) => {
  await knex.schema.createTable('plans', (t) => {
    id(t);
    t.string('name').notNullable();
    t.string('slug').notNullable().unique();
    t.string('description').nullable();
    t.decimal('price_monthly', 10, 2).notNullable().defaultTo(0);
    t.integer('branch_limit').unsigned().notNullable().defaultTo(1);
    t.integer('location_limit').unsigned().nullable();
    t.json('features').nullable();
    t.boolean('is_active').notNullable().defaultTo(true);
    t.integer('sort_order').unsigned().notNullable().defaultTo(0);
    ts(t);
  });

  await knex.schema.createTable('organizations', (t) => {
    id(t);
    ref(t, 'plan_id', 'plans', { nullable: true, onDelete: 'SET NULL' });
    t.string('name').notNullable();
    t.string('tagline', 160).nullable();
    t.string('support_email', 120).nullable();
    t.string('support_phone', 40).nullable();
    t.string('default_country_code', 5).notNullable().defaultTo('92');
    t.string('address', 255).nullable();
    t.string('slug').notNullable().unique();
    t.string('logo_path').nullable();
    t.string('primary_color', 20).notNullable().defaultTo('#0F766E');
    t.string('secondary_color', 20).notNullable().defaultTo('#134E4A');
    t.integer('branch_limit').unsigned().notNullable().defaultTo(3);
    t.timestamp('plan_expires_at').nullable().defaultTo(null);
    t.string('status', 20).notNullable().defaultTo('active'); // active, suspended
    t.string('domain').nullable().unique();
    t.string('domain_verification_token', 64).nullable();
    t.timestamp('domain_verified_at').nullable().defaultTo(null);
    t.string('public_base_url').nullable();
    t.string('welcome_text').nullable();
    t.string('thank_you_text').nullable();
    t.string('language', 10).notNullable().defaultTo('en');
    t.boolean('rtl_enabled').notNullable().defaultTo(false);
    t.string('default_locale', 10).notNullable().defaultTo('en');
    t.text('privacy_note').nullable();
    t.boolean('allow_anonymous').notNullable().defaultTo(false);
    t.integer('duplicate_window_minutes').unsigned().notNullable().defaultTo(60);
    ts(t);
    t.timestamp('deleted_at').nullable().defaultTo(null);
  });

  await knex.schema.createTable('branches', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    t.string('name').notNullable();
    t.string('slug').notNullable();
    t.string('address').nullable();
    t.string('city').nullable();
    t.boolean('is_active').notNullable().defaultTo(true);
    ts(t);
    t.unique(['organization_id', 'slug']);
    t.index(['organization_id', 'is_active']);
  });

  // ---- Auth: roles / permissions / users / tokens -------------------------------------------
  await knex.schema.createTable('roles', (t) => {
    id(t);
    t.string('name', 50).notNullable().unique(); // owner, superadmin, admin, staff
    ts(t);
  });

  await knex.schema.createTable('permissions', (t) => {
    id(t);
    t.string('name', 100).notNullable().unique();
    ts(t);
  });

  await knex.schema.createTable('role_has_permissions', (t) => {
    ref(t, 'permission_id', 'permissions');
    ref(t, 'role_id', 'roles');
    t.primary(['permission_id', 'role_id']);
  });

  await knex.schema.createTable('users', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations', { nullable: true, onDelete: 'SET NULL' });
    ref(t, 'branch_id', 'branches', { nullable: true, onDelete: 'SET NULL' });
    t.string('name').notNullable();
    t.string('email').notNullable().unique();
    t.string('phone').nullable();
    t.timestamp('email_verified_at').nullable().defaultTo(null);
    t.string('password').notNullable();
    t.string('role', 50).notNullable().defaultTo('staff'); // matches roles.name
    t.boolean('is_active').notNullable().defaultTo(true);
    t.timestamp('last_login_at').nullable().defaultTo(null);
    ts(t);
    t.index('role');
  });

  await knex.schema.createTable('api_tokens', (t) => {
    id(t);
    ref(t, 'user_id', 'users');
    t.string('name').notNullable().defaultTo('api');
    t.string('token_hash', 64).notNullable().unique(); // sha-256 of the plain token
    t.timestamp('last_used_at').nullable().defaultTo(null);
    t.timestamp('expires_at').nullable().defaultTo(null).index();
    ts(t);
  });

  await knex.schema.createTable('password_reset_tokens', (t) => {
    t.string('email').primary();
    t.string('token').notNullable();
    t.timestamp('created_at').nullable().defaultTo(null);
  });

  // ---- Forms ---------------------------------------------------------------------------------
  await knex.schema.createTable('forms', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'branch_id', 'branches', { nullable: true, onDelete: 'SET NULL' });
    t.string('name').notNullable();
    t.boolean('is_active').notNullable().defaultTo(true);
    t.json('customer_fields').nullable(); // null = use organization's setting
    t.json('extra_fields').nullable();
    t.string('welcome_title').nullable();
    t.text('welcome_text').nullable();
    t.string('thank_you_title').nullable();
    t.text('thank_you_text').nullable();
    ts(t);
    t.index(['organization_id', 'branch_id', 'is_active']);
  });

  await knex.schema.createTable('locations', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'branch_id', 'branches');
    ref(t, 'form_id', 'forms', { nullable: true, onDelete: 'SET NULL' });
    t.string('name').notNullable();
    t.string('slug').notNullable();
    t.string('type', 30).notNullable().defaultTo('other'); // room, table, counter, other
    t.string('qr_code_path').nullable();
    t.boolean('is_active').notNullable().defaultTo(true);
    t.integer('scans_count').unsigned().notNullable().defaultTo(0);
    t.timestamp('last_scan_at').nullable().defaultTo(null);
    ts(t);
    t.unique(['branch_id', 'slug']);
    t.index(['organization_id', 'branch_id', 'is_active']);
  });

  await knex.schema.createTable('form_categories', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'form_id', 'forms');
    t.string('name').notNullable();
    t.decimal('weight', 8, 2).nullable(); // null = sum of its question weights
    t.string('icon', 40).nullable();
    t.string('color', 20).nullable();
    t.integer('sort_order').unsigned().notNullable().defaultTo(0);
    t.boolean('is_active').notNullable().defaultTo(true);
    ts(t);
  });

  await knex.schema.createTable('questions', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'form_id', 'forms');
    ref(t, 'form_category_id', 'form_categories', { nullable: true, onDelete: 'SET NULL' });
    t.string('text').notNullable();
    t.string('type', 40).notNullable(); // star, emoji, single_choice, multi_choice, yes_no, nps, text
    t.boolean('is_required').notNullable().defaultTo(true);
    t.integer('sort_order').unsigned().notNullable().defaultTo(0);
    t.boolean('is_active').notNullable().defaultTo(true);
    t.decimal('weight', 8, 2).notNullable().defaultTo(1);
    t.boolean('is_critical').notNullable().defaultTo(false);
    t.boolean('follow_up_on_low').notNullable().defaultTo(false);
    t.tinyint('low_score_threshold').unsigned().notNullable().defaultTo(40);
    t.string('customer_name_mode', 20).nullable();
    ts(t);
  });

  await knex.schema.createTable('question_options', (t) => {
    id(t);
    ref(t, 'question_id', 'questions');
    t.string('label').notNullable();
    t.decimal('score_value', 8, 2).notNullable().defaultTo(0);
    t.integer('sort_order').unsigned().notNullable().defaultTo(0);
    ts(t);
  });

  await knex.schema.createTable('question_branch_overrides', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'branch_id', 'branches');
    ref(t, 'form_id', 'forms');
    ref(t, 'question_id', 'questions');
    t.boolean('is_hidden').notNullable().defaultTo(false);
    t.string('text_override').nullable();
    t.boolean('is_required_override').nullable();
    t.decimal('weight_override', 8, 2).nullable();
    t.integer('sort_order_override').unsigned().nullable();
    t.boolean('follow_up_on_low_override').nullable();
    t.tinyint('low_score_threshold_override').unsigned().nullable();
    ts(t);
    t.unique(['branch_id', 'question_id'], { indexName: 'qbo_branch_question_unique' });
    t.index(['organization_id', 'form_id', 'branch_id'], 'qbo_org_form_branch_idx');
  });

  await knex.schema.createTable('translations', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    t.string('translatable_type').notNullable();
    t.bigInteger('translatable_id').unsigned().notNullable();
    t.string('locale', 10).notNullable();
    t.string('field', 50).notNullable();
    t.text('value').notNullable();
    ts(t);
    t.unique(['translatable_type', 'translatable_id', 'locale', 'field'], { indexName: 'translations_unique' });
    t.index(['organization_id', 'locale'], 'translations_org_locale_idx');
  });

  // ---- Scoring, customers, feedback ---------------------------------------------------------
  await knex.schema.createTable('scoring_settings', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    t.unique('organization_id');
    t.decimal('flag_threshold', 8, 2).notNullable().defaultTo(40);
    t.boolean('flag_on_overall').notNullable().defaultTo(true);
    t.json('rating_bands').nullable();
    t.boolean('flag_on_critical_question').notNullable().defaultTo(true);
    t.decimal('critical_threshold', 5, 2).notNullable().defaultTo(50);
    t.boolean('flag_on_category').notNullable().defaultTo(true);
    t.decimal('flag_category_threshold', 8, 2).nullable().defaultTo(50);
    t.json('customer_fields').nullable(); // name/phone/email => required|optional|hidden
    ts(t);
  });

  await knex.schema.createTable('customers', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'branch_id', 'branches', { nullable: true, onDelete: 'SET NULL' });
    t.string('name').nullable();
    t.string('phone').nullable();
    t.string('email').nullable();
    t.text('notes').nullable();
    t.string('source', 20).notNullable().defaultTo('guest_form'); // guest_form, manual
    ts(t);
    t.index(['organization_id', 'phone']);
    t.index(['organization_id', 'email']);
  });

  await knex.schema.createTable('submissions', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'branch_id', 'branches');
    ref(t, 'location_id', 'locations');
    ref(t, 'form_id', 'forms');
    ref(t, 'customer_id', 'customers', { nullable: true, onDelete: 'SET NULL' });
    t.string('customer_name').nullable();
    t.string('customer_phone').nullable();
    t.string('customer_email').nullable();
    t.json('customer_extra').nullable();
    t.decimal('overall_score', 8, 2).nullable();
    t.string('rating_band', 40).nullable();
    t.json('category_scores').nullable();
    t.boolean('is_flagged').notNullable().defaultTo(false);
    t.json('flag_reasons').nullable();
    t.string('ip_address', 45).nullable();
    t.text('user_agent').nullable();
    t.timestamp('submitted_at').notNullable().defaultTo(knex.fn.now());
    ts(t);
    t.index(['organization_id', 'submitted_at']);
    t.index(['branch_id', 'is_flagged']);
    t.index(['location_id', 'submitted_at']);
  });

  await knex.schema.createTable('submission_answers', (t) => {
    id(t);
    ref(t, 'submission_id', 'submissions');
    ref(t, 'question_id', 'questions', { nullable: true, onDelete: 'SET NULL' });
    t.string('question_text_snapshot').notNullable();
    t.string('question_type_snapshot', 40).notNullable();
    t.string('option_label_snapshot').nullable();
    t.decimal('score_snapshot', 8, 2).nullable();
    t.decimal('weight_snapshot', 8, 2).notNullable().defaultTo(1);
    t.text('free_text_value').nullable();
    t.boolean('is_critical_snapshot').notNullable().defaultTo(false);
    t.bigInteger('form_category_id').unsigned().nullable();
    t.string('category_name_snapshot').nullable();
    ts(t);
  });

  await knex.schema.createTable('feedback_cases', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'branch_id', 'branches');
    ref(t, 'submission_id', 'submissions');
    t.unique('submission_id');
    ref(t, 'assigned_to', 'users', { nullable: true, onDelete: 'SET NULL' });
    t.string('status', 30).notNullable().defaultTo('open'); // open, in_progress, resolved
    t.string('priority', 20).notNullable().defaultTo('medium'); // medium, high, urgent
    t.text('resolution').nullable();
    t.timestamp('resolved_at').nullable().defaultTo(null);
    ts(t);
    t.index(['organization_id', 'status']);
    t.index(['branch_id', 'status']);
  });

  await knex.schema.createTable('case_notes', (t) => {
    id(t);
    ref(t, 'feedback_case_id', 'feedback_cases');
    ref(t, 'user_id', 'users');
    t.text('note').notNullable();
    ts(t);
  });

  await knex.schema.createTable('notification_settings', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    t.unique('organization_id');
    t.boolean('email_on_flagged').notNullable().defaultTo(true);
    t.json('notify_emails').nullable();
    t.boolean('whatsapp_enabled').notNullable().defaultTo(false);
    t.boolean('weekly_summary_enabled').notNullable().defaultTo(false);
    t.string('weekly_summary_day', 10).notNullable().defaultTo('monday');
    ts(t);
  });

  await knex.schema.createTable('customer_messages', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'customer_id', 'customers');
    ref(t, 'user_id', 'users', { nullable: true, onDelete: 'SET NULL' });
    ref(t, 'submission_id', 'submissions', { nullable: true, onDelete: 'SET NULL' });
    t.string('channel', 20).notNullable(); // email, whatsapp
    t.string('to_address').notNullable();
    t.string('subject').nullable();
    t.text('body').notNullable();
    t.string('status', 30).notNullable().defaultTo('sent'); // queued, sent, failed, link_ready
    t.string('external_link').nullable();
    t.text('error_message').nullable();
    t.timestamp('sent_at').nullable().defaultTo(null);
    ts(t);
    t.index(['organization_id', 'customer_id']);
  });

  await knex.schema.createTable('location_scans', (t) => {
    id(t);
    ref(t, 'organization_id', 'organizations');
    ref(t, 'branch_id', 'branches');
    ref(t, 'location_id', 'locations');
    t.timestamp('scanned_at').notNullable().defaultTo(knex.fn.now());
    t.index(['organization_id', 'scanned_at']);
    t.index(['location_id', 'scanned_at']);
  });

  // In-app notifications (bell icon): one row per user per event.
  await knex.schema.createTable('notifications', (t) => {
    t.uuid('id').primary();
    t.string('type').notNullable();
    ref(t, 'user_id', 'users');
    t.text('data').notNullable(); // JSON string
    t.timestamp('read_at').nullable().defaultTo(null);
    ts(t);
    t.index(['user_id', 'read_at']);
  });
};

exports.down = async (knex) => {
  await knex.raw('SET FOREIGN_KEY_CHECKS = 0');
  const tables = [
    'notifications', 'location_scans', 'customer_messages', 'notification_settings', 'case_notes',
    'feedback_cases', 'submission_answers', 'submissions', 'customers', 'scoring_settings',
    'translations', 'question_branch_overrides', 'question_options', 'questions', 'form_categories',
    'locations', 'forms', 'password_reset_tokens', 'api_tokens', 'users', 'role_has_permissions',
    'permissions', 'roles', 'branches', 'organizations', 'plans',
  ];
  for (const t of tables) await knex.schema.dropTableIfExists(t);
  await knex.raw('SET FOREIGN_KEY_CHECKS = 1');
};

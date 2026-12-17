ASSESSLY — FRESH DATABASE TEMPLATE

Files
-----
1. Assessly_Fresh_Schema_Only.sql
   Creates the full schema with tables, primary keys, indexes, and foreign keys.
   It contains NO INSERT statements and NO data rows.

2. Assessly_Optional_Default_Data.sql
   Optional generic data only: assessment types, default public-page content,
   platform feature descriptions, workflows, and generic social-link placeholders.
   It contains no user/student/teacher accounts or private records.
   Paid plan rows are intentionally omitted because monetization was disabled
   in the current project.

Database coverage
-----------------
Based on the Assessly project ZIP's database/assessly.sql and migrations through
2026_11_12_teacher_controlled_retakes.sql, plus the allow_early_access column
referenced by the current assessment backend/frontend code.

The schema-only file creates 37 tables, including schema_migrations and
assessment_retake_grants. It includes per-attempt deadline fields.

Import in phpMyAdmin
--------------------
1. In phpMyAdmin, click New and create a NEW empty database, e.g. assessly_template.
2. Select that new database in the left sidebar.
3. Open Import.
4. Choose Assessly_Fresh_Schema_Only.sql and click Import.
5. Optional: if you want the standard assessment-type options and public-page
   content, import Assessly_Optional_Default_Data.sql into the same database.

Do not import these files into your existing live assessly database: the schema
file is a fresh-create template, not an upgrade or reset script.

Connect the application
-----------------------
Update backend/.env:
DB_NAME=assessly_template

Keep your existing DB_HOST, DB_USER, and DB_PASSWORD values as appropriate.
Do not put real credentials in shared templates.

Fresh accounts
--------------
The users table is empty. Create a new teacher/admin account through the app's
normal registration/verification workflow or your project's approved bootstrap
process. Do not copy password hashes from the old database.

Compatibility note
------------------
The source dump identifies MariaDB 10.4.32. Use a compatible MariaDB/MySQL
version and test the imported database before connecting a live application.

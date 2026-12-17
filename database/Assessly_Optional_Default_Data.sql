-- Assessly Optional Generic Default Data
-- Import this AFTER Assessly_Fresh_Schema_Only.sql, only if you want
-- the standard assessment types and generic public landing-page content.
-- Contains no user accounts, student/teacher records, classes, questions,
-- assessments, submissions, uploads, payments, or other private records.
-- Monetization plan rows are intentionally excluded.

SET NAMES utf8mb4;
START TRANSACTION;

-- Default reference content: assessment_types
INSERT INTO `assessment_types` (`id`, `code`, `name`) VALUES
(1, 'QUICK_TEST', 'Quick Test'),
(2, 'CLASS_TEST', 'Class Test'),
(3, 'ASSIGNMENT', 'Assignment'),
(4, 'HOMEWORK', 'Homework'),
(5, 'QUIZ', 'Quiz'),
(6, 'MIDTERM', 'Mid-Term / Internal Assessment'),
(7, 'END_TERM', 'End-Term / Semester Exam'),
(8, 'PRACTICAL', 'Practical / Lab Test'),
(9, 'VIVA', 'Viva / Oral'),
(10, 'PRESENTATION', 'PPT / Presentation'),
(11, 'CODING', 'Coding Test'),
(12, 'PROJECT', 'Project / Final Submission'),
(13, 'DESCRIPTIVE', 'Descriptive Exam');

-- Default reference content: platform_features
INSERT INTO `platform_features` (`id`, `title`, `description`, `icon`, `display_order`, `is_active`) VALUES
(1, 'AI question generation', 'Generate draft MCQs, short answers, true/false, and mixed questions from your topic or subject.', 'WandSparkles', 1, 1),
(2, 'Flexible assessments', 'Use one assessment engine for tests, assignments, exams, practicals, presentations, and projects.', 'ClipboardList', 2, 1),
(3, 'Classes and invites', 'Create classes, share codes, and keep class membership separate from permanent profile data.', 'Users', 3, 1),
(4, 'Evaluation and results', 'Review submissions, award marks, add feedback, and publish results from one workflow.', 'BarChart3', 4, 1),
(5, 'Reusable question bank', 'Keep teacher-owned questions organized for reuse across future assessments.', 'FileText', 5, 1),
(6, 'Secure multi-user foundation', 'Use role-based access, protected APIs, and database-backed ownership checks.', 'ShieldCheck', 6, 1);

-- Default reference content: platform_settings
INSERT INTO `platform_settings` (`setting_key`, `setting_value`) VALUES
('benefits', '[{\"title\": \"One assessment engine\", \"description\": \"Use the same flexible workflow for quizzes, assignments, exams, practicals, and more.\"}, {\"title\": \"AI stays reviewable\", \"description\": \"Generate questions faster while keeping teacher control before anything is published.\"}, {\"title\": \"Data belongs to the workspace\", \"description\": \"Classes, submissions, results, notifications, and preferences are stored against real accounts.\"}]'),
('features_description', '\"Keep assessment creation, delivery, evaluation, and results in one place.\"'),
('features_title', '\"Everything needed to run assessments well.\"'),
('hero', '{\"eyebrow\": \"AI-powered assessment platform\", \"title\": \"Create, assess, and learn in one workspace.\", \"description\": \"Built for teachers and students with flexible assessments, AI assistance, and clear results.\"}');

-- Default reference content: platform_workflows
INSERT INTO `platform_workflows` (`id`, `role`, `title`, `description`, `steps_json`, `display_order`, `is_active`) VALUES
(1, 'teacher', 'From class creation to published results.', 'Create, review, assign, evaluate, and publish without leaving the platform.', '[\"Create a class\", \"Build or generate questions\", \"Review and publish\", \"Students attempt + autosave\", \"Evaluate and add feedback\", \"Publish results\"]', 1, 1),
(2, 'student', 'Join once. Complete work. See results.', 'Use one workspace for classes, assessments, submissions, feedback, and published results.', '[\"Join a class\", \"Open an assignment\", \"Answer and autosave\", \"Review before submit\", \"Track evaluation\", \"View published result\"]', 2, 1);

-- Default reference content: social_links
INSERT INTO `social_links` (`id`, `platform`, `label`, `url`, `display_order`, `is_active`) VALUES
(1, 'instagram', 'Instagram', 'https://instagram.com', 1, 1),
(2, 'github', 'GitHub', 'https://github.com', 2, 1),
(3, 'linkedin', 'LinkedIn', 'https://linkedin.com', 3, 1),
(4, 'feedback', 'Feedback', 'mailto:feedback@assessly.example', 4, 1);

COMMIT;

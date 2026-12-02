-- Adds Spanish translations for the findings and solutions catalog used in alarm resolution.
ALTER TABLE iom.findings
    ADD COLUMN IF NOT EXISTS finding_text_es VARCHAR(500);

ALTER TABLE iom.solutions
    ADD COLUMN IF NOT EXISTS solution_text_es VARCHAR(500);

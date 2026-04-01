-- Fix FK constraints that block user deletion.
-- Change RESTRICT → SET NULL for created_by / added_by columns.

ALTER TABLE items MODIFY added_by CHAR(36) NULL;
ALTER TABLE items DROP FOREIGN KEY fk_items_added;
ALTER TABLE items ADD CONSTRAINT fk_items_added FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE lists MODIFY created_by CHAR(36) NULL;
ALTER TABLE lists DROP FOREIGN KEY fk_lists_user;
ALTER TABLE lists ADD CONSTRAINT fk_lists_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE households MODIFY created_by CHAR(36) NULL;
ALTER TABLE households DROP FOREIGN KEY fk_hh_user;
ALTER TABLE households ADD CONSTRAINT fk_hh_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE templates MODIFY created_by CHAR(36) NULL;
ALTER TABLE templates DROP FOREIGN KEY templates_ibfk_2;
ALTER TABLE templates ADD CONSTRAINT fk_templates_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
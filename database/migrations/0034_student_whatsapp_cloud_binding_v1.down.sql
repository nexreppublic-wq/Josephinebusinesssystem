-- No destructive rollback. Restore the verified pre-upgrade database backup.
DO $$ BEGIN RAISE EXCEPTION 'V8_FULL_BACKUP_RESTORE_REQUIRED'; END $$;

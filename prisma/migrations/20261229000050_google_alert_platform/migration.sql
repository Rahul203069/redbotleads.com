-- PostgreSQL requires the new enum value to commit before it can be used.
ALTER TYPE "SourcePlatform" ADD VALUE IF NOT EXISTS 'google_alerts';

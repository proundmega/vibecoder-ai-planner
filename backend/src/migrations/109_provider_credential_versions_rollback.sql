-- Rollback: 109_provider_credential_versions.sql
-- Drops the credential version-history table. Current credentials in
-- provider_credentials.api_key_encrypted are left untouched.

DROP TABLE IF EXISTS provider_credential_versions;

# AI Marketing Manager Runtime Package Migration Record

- Source Master: `AI-Marketing-Manager-Master-Template-v1.0`
- Source Status: `STABLE MASTER`
- Source Master Version: `1.0`
- Runtime Agent Package Version: `1.0.0`
- Migration Date: `2026-09-15`
- Migration Manifest Version: `1.0.0`
- Source Files Audited: `57`
- Eligible Source Files Migrated: `56`
- Explicitly Excluded Files: `1`
- Source Master aggregate SHA-256 before migration: `c86d617164bb7b27a273b6a8b38f4de88e28a9659584cae10fb335953bca7665`
- Eligible source aggregate SHA-256: `3190eff6357053db6dbbf9eb0d85e0d7fd45512f8cbf12157636cd578e3b2b2c`

The exact source-to-runtime mapping and individual file hashes are recorded in `source-file-map.v1.json`. Approved source contents were copied byte-for-byte. Runtime manifests, registries, schemas, composition metadata, and validators are adapter/wrapper artifacts; they do not replace or modify the Canonical Master.

## Explicit exclusion

`validation/FORBIDDEN-COMPANY-DATA-PATTERNS.txt` was not copied because Human Review identified company-specific validation values. Dashboard validation uses a generic caller-supplied company-identifier boundary instead.

## Source-of-truth rule

The original Master Template remains the development and release source, independently capable of validation, testing, versioning, and ZIP export. This Dashboard package is a runtime release, not the canonical authoring location.

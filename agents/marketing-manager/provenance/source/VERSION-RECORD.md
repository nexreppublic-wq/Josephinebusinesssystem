# Version Record

- Version: AI Marketing Manager Master Template v1.0
- Status: STABLE MASTER
- Date: 2026-08-13
- Framework consolidation: 2026-08-14
- Classification: company-neutral deployment master
- Production relationship: independent package; production/reference implementations remain outside this directory and are not runtime fallback sources.

## Included

- AI Marketing Manager role and Operating SOP.
- Marketing Strategy & Action Plan Workflow and required 10-section output.
- Campaign Planning, Campaign Brief, Content Direction, KPI Plan, and AI Employee Task Brief templates.
- Marketing Commander collaboration interfaces for Brand Ambassador, Ads Specialist, and Sales Consultant without their complete systems.
- Company Brain reading and Ask Human rules.
- Campaign Brief schema and validator.
- Campaign Content Pack Generator structure and validators.
- Self-Check, Approval Gate, Dashboard Update Check, and security rules.
- Dashboard Schema with empty states.
- Optional read-only advertising data contract.
- Deployment Checklist, Quick Test, and Employee Ready criteria.
- Company-data leakage and boundary tests.
- Cross-industry audit covering real estate, restaurant, e-commerce, education, beauty, insurance, automotive, and professional services.

## Excluded

- Company Brain content, product facts, offers, prices, schedules, customers, contacts, locations, campaigns, media, testimonials, business metrics, advertising account details, credentials, project identifiers, production URLs, and real marketing data.

## Change Rule

Company deployments may populate Company Customization Variables in their own instance. They must not write company facts into this master. After the 2026-08-14 framework consolidation and validation, this v1.0 directory is protected. Future core changes require a new version directory.

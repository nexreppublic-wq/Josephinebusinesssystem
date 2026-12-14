# Deployment Checklist

`Master Template → Learner Company Brain → Company Customization → Configure Core → Configure Optional Capabilities → Quick Test → Employee Ready`

## 1. Copy

- Copy the master to a separate learner-company workspace.
- Do not modify the stable master.
- Confirm the copy contains no company data, credentials, production identifiers, or real Campaign artifacts.

## 2. Company Brain

- Read the learner company's company, product, customer, brand, channel, goal, claim, permission, and approval records.
- Ask only for blocking missing information.
- Do not use reference or example data.

## 3. Customize

- Populate Company Customization Variables in the company instance.
- Confirm Current Goal, Current Campaign, metrics definitions, data sources, and Approval Owner.
- Complete one real company Campaign Brief.
- Keep credentials outside configuration files.

## 4. Configure

- Install or expose the bundled Strategy & Action Plan skill and optional Content Pack skill.
- Confirm Marketing Commander handoff boundaries for the three specialist roles.
- Optionally configure the eight Dashboard sections using company data; keep missing values as `pending_update`.
- Optionally connect the company's own read-only advertising data source.
- Confirm no publishing or advertising write capability exists.

## 5. Quick Test

- Run `QUICK-TEST.md` once with a real, low-risk company marketing goal.
- Test the 10-section plan, Missing Input, one specialist task brief, Pending Approval, one human approval event, and Dashboard Update Check or its not-configured state.

## 6. Employee Ready

- Owner confirms company facts, role boundary, Approval Gate, Dashboard, and data connection boundary.
- Record company-instance version and deployment date.
- Mark `EMPLOYEE READY` only after all Quick Test checks pass.

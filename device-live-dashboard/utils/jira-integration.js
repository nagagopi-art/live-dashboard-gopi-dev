import 'dotenv/config';
import { logger } from '../interfaces/logger.js';

const JIRA_URL = process.env.JIRA_URL;
const JIRA_EMAIL = process.env.JIRA_EMAIL;
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN;
const DEFAULT_JIRA_PROJECT_KEY = process.env.JIRA_PROJECT_KEY;
// Jira "Start Date" custom field id. Defaults to the common Jira Cloud id; override per-instance via env.
const JIRA_START_DATE_FIELD = process.env.JIRA_START_DATE_FIELD || 'customfield_10015';

const AUTH = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
const HEADERS = {
    'Content-Type': 'application/json',
    'Authorization': `Basic ${AUTH}`
};

// Maps internal support ticket statuses → Jira TRANSITION names (not status names).
// The "Backlog" transition lands on the "To_Do" status on both NXVSW and NXVFW.
const STATUS_MAP = {
    open: 'backlog',
    // A raiser replying *reject to an Assignee Closed ticket sets it back to 'reopen',
    // which counts as an active ticket again. Without this entry updateJiraStatus found
    // no mapping and silently left the issue in Done, so the board showed finished work
    // while the customer was still waiting.
    reopen: 'backlog',
    acknowledged: 'selected for development',
    inprogress: 'in progress',
    resolved: 'done',
    closed: 'done',
    developer_closed: 'done'
};

// Maps support ticket category → Jira issue type. These names exist on NXVSW.
const CATEGORY_ISSUETYPE_MAP = {
    'Enhancement': 'Enhancement',
    'Change Request': 'Story',
    'New Feature': 'Story',
    'Bug': 'Production Issue'
};

const DEFAULT_ISSUE_TYPE = 'Production Issue';

// NXVFW (NextVue FW) defines only Task, Sub-Task, Story, Bug and Epic — it has no
// "Production Issue", "Enhancement" or "New Feature". Creating an issue with a type the
// project doesn't define fails with a 400 ("Specify a valid issue type"), so map the
// NXVSW-only names onto types NXVFW actually has. Projects absent from this map use
// CATEGORY_ISSUETYPE_MAP unchanged.
const PROJECT_ISSUETYPE_OVERRIDES = {
    NXVFW: {
        'Production Issue': 'Bug',
        'Enhancement': 'Story',
        'New Feature': 'Story'
    }
};

// Jira date fields (duedate, start date) take a plain yyyy-MM-dd string. Postgres DATE
// columns come back as Date objects, so normalize both shapes and reject anything else.
const toJiraDate = (value) => {
    if (!value) return null;
    if (value instanceof Date) {
        return isNaN(value) ? null : value.toLocaleDateString('en-CA');
    }
    const str = String(value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(str) ? str : null;
};

const resolveIssueType = (category, project) => {
    const issueType = CATEGORY_ISSUETYPE_MAP[category] || DEFAULT_ISSUE_TYPE;
    return PROJECT_ISSUETYPE_OVERRIDES[project]?.[issueType] || issueType;
};

// Single source of truth for the issue description, so a later edit (e.g. the dashboard
// changing Pond/Device) regenerates exactly the same layout the issue was created with.
const buildJiraDescription = (ticket) => [
    `Message: ${ticket.message || ''}`,
    `Farm: ${ticket.farm_name || 'N/A'}`,
    `Raised By: ${ticket.raised_by || 'N/A'}`,
    `Category: ${ticket.device_type || ticket.category || 'General'}`,
    `Pond: ${ticket.pond_name || 'N/A'}`,
    `Device: ${ticket.device_name || 'N/A'} (${ticket.device_type || 'N/A'})`,
    `Priority: ${ticket.priority || 'NORMAL'}`,
    `Ticket ID: #${ticket.id || ''}`
].join('\n');

// Refresh the description after fields shown in it change (Pond, Device, ...).
// The caller must pass the FULL ticket row, not just the changed fields — the whole
// description is regenerated, so anything missing would be written back as 'N/A'.
export const updateJiraDescription = async (issueKey, ticket) => {
    if (!JIRA_URL || !issueKey || !ticket) return;
    try {
        const res = await jiraFetch(`/issue/${issueKey}`, {
            method: 'PUT',
            body: JSON.stringify({ fields: { description: buildJiraDescription(ticket) } })
        });

        if (!res.ok) {
            const err = await res.text();
            logger.error(`[Jira] Failed to update description for ${issueKey}: ${err}`);
            return;
        }

        logger.info(`[Jira] Updated description for ${issueKey} (pond: ${ticket.pond_name || 'N/A'}, device: ${ticket.device_name || 'N/A'})`);
    } catch (err) {
        logger.error(`[Jira] Error updating description for ${issueKey}: ${err.message}`);
    }
};

const jiraFetch = async (path, options = {}) => {
    const res = await fetch(`${JIRA_URL}/rest/api/2${path}`, {
        ...options,
        headers: { ...HEADERS, ...(options.headers || {}) }
    });
    return res;
};

export const createJiraTicket = async (ticket, projectKey) => {
    const project = projectKey || DEFAULT_JIRA_PROJECT_KEY;
    if (!JIRA_URL || !JIRA_EMAIL || !JIRA_API_TOKEN || !project) return null;
    try {
        const rawSummary = `${ticket.translated_text || ticket.message || 'Support Ticket'} | ${ticket.farm_name || ''} | ${ticket.raised_by || ''}`.replace(/[\r\n]+/g, ' ');
        const summary = rawSummary.length > 255 ? rawSummary.substring(0, 252) + '...' : rawSummary;
        const description = buildJiraDescription(ticket);

        const issueType = resolveIssueType(ticket.category, project);

        const fields = {
            project: { key: project },
            summary,
            description,
            issuetype: { name: issueType }
        };

        // Seed duedate from the ticket's estimation date at creation time.
        // CRITICAL/SUPER CRITICAL tickets are auto-estimated in a setImmediate that is
        // queued BEFORE the one creating this issue, so it runs while jira_issue_key is
        // still null and its updateJiraEstimationDate call is skipped by the `if (jiraKey)`
        // guard — silently, leaving the duedate empty forever. Setting it here instead
        // removes the ordering dependency entirely: by now the date is already in the DB.
        const estimationDate = toJiraDate(ticket.estimation_date);
        if (estimationDate) fields.duedate = estimationDate;

        // Map Farm → Component. "Unknown Farm" (or missing) is normalized to "General".
        const rawFarm = (ticket.farm_name || '').trim();
        const componentSourceName = (!rawFarm || rawFarm.toLowerCase() === 'unknown farm') ? 'General' : rawFarm;
        const componentName = await ensureJiraComponent(componentSourceName, project);
        if (componentName) fields.components = [{ name: componentName }];

        let res = await jiraFetch('/issue', {
            method: 'POST',
            body: JSON.stringify({ fields })
        });

        // If create fails because of components (e.g. permission/validation), retry without components.
        if (!res.ok && fields.components) {
            const errText = await res.text();
            logger.warn(`[Jira] Create with component failed, retrying without component: ${errText}`);
            delete fields.components;
            res = await jiraFetch('/issue', {
                method: 'POST',
                body: JSON.stringify({ fields })
            });
        }

        if (!res.ok) {
            const err = await res.text();
            logger.error(`[Jira] Failed to create issue in ${project}: ${err}`);
            return null;
        }

        const data = await res.json();
        const issueKey = data.key;
        logger.info(`[Jira] Created issue ${issueKey} for support ticket #${ticket.id}`);

        // Upload attachments (non-blocking for the issue key return)
        if (Array.isArray(ticket.attachments) && ticket.attachments.length > 0) {
            uploadJiraAttachments(issueKey, ticket.attachments).catch(e =>
                logger.error(`[Jira] Attachment upload error for ${issueKey}: ${e.message}`)
            );
        }

        // Transition to the correct status if not default
        const jiraStatus = STATUS_MAP[(ticket.status || 'open').toLowerCase()];
        if (jiraStatus && jiraStatus !== 'backlog') {
            await updateJiraStatus(issueKey, ticket.status || 'open');
        }

        return issueKey;
    } catch (err) {
        logger.error(`[Jira] Error creating issue: ${err.message}`);
        return null;
    }
};

// Components are per-project, so the caller's project must be threaded through here —
// otherwise farm components for NXVFW tickets get looked up/created on NXVSW.
const ensureJiraComponent = async (name, project) => {
    try {
        const listRes = await jiraFetch(`/project/${project}/components`);
        if (listRes.ok) {
            const components = await listRes.json();
            const match = components.find(c => c.name?.toLowerCase() === name.toLowerCase());
            if (match) return match.name;
        }

        const createRes = await jiraFetch('/component', {
            method: 'POST',
            body: JSON.stringify({ name, project })
        });
        if (createRes.ok) {
            const created = await createRes.json();
            logger.info(`[Jira] Created component "${created.name}" in ${project}`);
            return created.name;
        }

        const err = await createRes.text();
        logger.warn(`[Jira] Could not create component "${name}": ${err}`);
        return null;
    } catch (err) {
        logger.warn(`[Jira] ensureJiraComponent error for "${name}": ${err.message}`);
        return null;
    }
};

export const uploadJiraAttachments = async (issueKey, attachments) => {
    if (!JIRA_URL || !issueKey || !Array.isArray(attachments) || attachments.length === 0) return;
    for (const att of attachments) {
        const url = att?.url;
        if (!url) continue;
        try {
            const fileRes = await fetch(url);
            if (!fileRes.ok) {
                logger.warn(`[Jira] Failed to download attachment ${url}: ${fileRes.status}`);
                continue;
            }
            const blob = await fileRes.blob();
            const filename = (url.split('/').pop() || 'attachment').split('?')[0];

            const form = new FormData();
            form.append('file', blob, filename);

            const uploadRes = await fetch(`${JIRA_URL}/rest/api/2/issue/${issueKey}/attachments`, {
                method: 'POST',
                headers: {
                    'Authorization': `Basic ${AUTH}`,
                    'X-Atlassian-Token': 'no-check'
                },
                body: form
            });

            if (!uploadRes.ok) {
                const err = await uploadRes.text();
                logger.error(`[Jira] Failed to attach ${filename} to ${issueKey}: ${err}`);
            } else {
                logger.info(`[Jira] Attached ${filename} to ${issueKey}`);
            }
        } catch (err) {
            logger.error(`[Jira] Error uploading attachment to ${issueKey}: ${err.message}`);
        }
    }
};

export const updateJiraStatus = async (issueKey, internalStatus) => {
    if (!JIRA_URL || !issueKey) return;
    try {
        const targetStatus = STATUS_MAP[internalStatus.toLowerCase()];
        if (!targetStatus) {
            logger.warn(`[Jira] No STATUS_MAP entry for internal status "${internalStatus}" (issue ${issueKey}) — skipping transition.`);
            return;
        }

        // Fetch available transitions
        const transRes = await jiraFetch(`/issue/${issueKey}/transitions`);
        if (!transRes.ok) {
            const err = await transRes.text();
            logger.error(`[Jira] Failed to fetch transitions for ${issueKey} (${transRes.status}): ${err}`);
            return;
        }

        const transData = await transRes.json();
        logger.info(`[Jira] ${issueKey} target "${targetStatus}" — available transitions: ${transData.transitions?.map(t => t.name).join(', ')}`);
        const match = transData.transitions?.find(
            t => t.name.toLowerCase() === targetStatus.toLowerCase()
        );

        if (!match) {
            logger.warn(`[Jira] Transition "${targetStatus}" not found for ${issueKey}. Available: ${transData.transitions?.map(t => t.name).join(', ')}`);
            return;
        }

        const res = await jiraFetch(`/issue/${issueKey}/transitions`, {
            method: 'POST',
            body: JSON.stringify({ transition: { id: match.id } })
        });

        if (!res.ok) {
            const err = await res.text();
            logger.error(`[Jira] Failed to transition ${issueKey}: ${err}`);
            return;
        }

        logger.info(`[Jira] Transitioned ${issueKey} → ${targetStatus}`);
    } catch (err) {
        logger.error(`[Jira] Error updating status for ${issueKey}: ${err.message}`);
    }
};

// Sync the Jira issue type when a support ticket's category changes.
// Category → issue type via CATEGORY_ISSUETYPE_MAP (Bug→Production Issue,
// Enhancement→Enhancement, Change Request/New Feature→Story; anything else
// falls back to Production Issue), then remapped for projects that don't define
// those names (see PROJECT_ISSUETYPE_OVERRIDES) — the project is taken from the
// issue key's prefix, e.g. "NXVFW-42" → NXVFW. NOTE: some Jira projects restrict
// editing the issue type after creation (it must be on the Edit screen / allowed by
// the workflow) — if so the PUT returns an error, which we log without throwing.
export const updateJiraIssueType = async (issueKey, category) => {
    if (!JIRA_URL || !issueKey || !category) return;
    try {
        const issueType = resolveIssueType(category, issueKey.split('-')[0]);
        const res = await jiraFetch(`/issue/${issueKey}`, {
            method: 'PUT',
            body: JSON.stringify({ fields: { issuetype: { name: issueType } } })
        });
        if (!res.ok) {
            const err = await res.text();
            logger.error(`[Jira] Failed to update issue type for ${issueKey} → "${issueType}" (category "${category}"): ${err}`);
            return;
        }
        logger.info(`[Jira] Updated issue type for ${issueKey} → ${issueType} (category "${category}")`);
    } catch (err) {
        logger.error(`[Jira] Error updating issue type for ${issueKey}: ${err.message}`);
    }
};

export const updateJiraEstimationDate = async (issueKey, estimationDate) => {
    if (!JIRA_URL || !issueKey || !estimationDate) return;
    try {
        // Callers pass either a 'yyyy-MM-dd' string or a Date straight off the DB row.
        const duedate = toJiraDate(estimationDate);
        if (!duedate) {
            logger.warn(`[Jira] Ignoring unparseable estimation date for ${issueKey}: ${estimationDate}`);
            return;
        }

        const res = await jiraFetch(`/issue/${issueKey}`, {
            method: 'PUT',
            body: JSON.stringify({ fields: { duedate } })
        });

        if (!res.ok) {
            const err = await res.text();
            logger.error(`[Jira] Failed to update duedate for ${issueKey}: ${err}`);
            return;
        }

        logger.info(`[Jira] Updated duedate for ${issueKey} → ${duedate}`);
    } catch (err) {
        logger.error(`[Jira] Error updating duedate for ${issueKey}: ${err.message}`);
    }
};

export const updateJiraStartDate = async (issueKey, startDate) => {
    if (!JIRA_URL || !issueKey || !startDate) return;
    try {
        const isoDate = startDate instanceof Date
            ? startDate.toISOString().slice(0, 10)
            : String(startDate).slice(0, 10);

        const res = await jiraFetch(`/issue/${issueKey}`, {
            method: 'PUT',
            body: JSON.stringify({ fields: { [JIRA_START_DATE_FIELD]: isoDate } })
        });

        if (!res.ok) {
            const err = await res.text();
            logger.error(`[Jira] Failed to update start date for ${issueKey} (${JIRA_START_DATE_FIELD}): ${err}`);
            return;
        }

        logger.info(`[Jira] Updated start date for ${issueKey} → ${isoDate}`);
    } catch (err) {
        logger.error(`[Jira] Error updating start date for ${issueKey}: ${err.message}`);
    }
};

export const deleteJiraIssue = async (issueKey) => {
    if (!JIRA_URL || !issueKey) return;
    try {
        const res = await jiraFetch(`/issue/${issueKey}`, { method: 'DELETE' });
        if (res.status === 204) {
            logger.info(`[Jira] Deleted issue ${issueKey}`);
        } else {
            const err = await res.text();
            logger.error(`[Jira] Failed to delete ${issueKey}: ${err}`);
        }
    } catch (err) {
        logger.error(`[Jira] Error deleting ${issueKey}: ${err.message}`);
    }
};

export const assignJiraUser = async (issueKey, userName) => {
    if (!JIRA_URL || !issueKey || !userName) return;
    try {
        // Search using first name to get broader results
        const firstName = userName.trim().split(' ')[0];
        const searchRes = await jiraFetch(`/user/search?query=${encodeURIComponent(firstName)}&maxResults=20`);
        if (!searchRes.ok) {
            logger.warn(`[Jira] User search failed for "${userName}"`);
            return;
        }

        const users = await searchRes.json();
        const normalizedInput = userName.trim().toLowerCase();
        const inputWords = normalizedInput.split(/\s+/).filter(Boolean);

        // Prefer exact (case-insensitive, whitespace-trimmed) displayName match —
        // a substring match would let "Pavan" resolve to "Pavani" (and similar
        // name-prefix collisions). Fall back to word-boundary match only if no
        // exact match exists.
        const wordBoundary = (haystack, needle) =>
            new RegExp(`\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(haystack);

        const match = users.find(u => (u.displayName || '').trim().toLowerCase() === normalizedInput)
            || users.find(u => {
                const jiraName = (u.displayName || '').toLowerCase();
                return inputWords.some(word => word.length > 2 && wordBoundary(jiraName, word));
            });

        if (!match) {
            logger.warn(`[Jira] No Jira user found matching "${userName}"`);
            return;
        }

        const assignRes = await jiraFetch(`/issue/${issueKey}/assignee`, {
            method: 'PUT',
            body: JSON.stringify({ accountId: match.accountId })
        });

        if (!assignRes.ok) {
            const err = await assignRes.text();
            logger.error(`[Jira] Failed to assign ${match.displayName} to ${issueKey}: ${err}`);
            return;
        }

        logger.info(`[Jira] Assigned ${match.displayName} (${match.accountId}) to ${issueKey}`);
    } catch (err) {
        logger.error(`[Jira] Error assigning user to ${issueKey}: ${err.message}`);
    }
};

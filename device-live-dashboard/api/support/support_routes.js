import express from 'express';
import multer from 'multer';
const { Router } = express;
export const supportApiRouter = Router();
const upload = multer({ storage: multer.memoryStorage() });

import { authenticateUser } from '../auth-platform.js';
import {
    createSupportTicket,
    createSupportTicketMessage,
    getSupportTickets,
    updateSupportTicketStatus,
    getSupportTicketMessages,
    sendSupportTicketReply,
    updateSupportTicketAssignees,
    reassignTicketByChat,
    updateTicketDeviceType,
    updateSupportTicketPriority,
    updateSupportTicket,
    sendSummaryReport,
    deleteSupportTickets,
    updateTicketCategory,
    updateTicketTags,
    updateTicketEstimate,
    getDeviceHierarchyByDeviceId,
    createAutoCloseMonitoringAlarmRemote,
    getTicketTimeline,
    updateTicketRootCause,
    setTicketFieldSupport
} from './support_tickets.js';
// import { startTestEscalation } from './exotel_test.js';

import { usersApiRouter } from './users.js';
import { farmsApiRouter } from './farms.js';
import { groupsApiRouter } from './groups.js';
import { productTypesApiRouter } from './product_types.js';
import { productOwnersApiRouter } from './product_owners.js';
import { rootCauseMastersApiRouter } from './root_causes.js';
import {
    createCategoryType,
    getCategoryTypes,
    updateCategoryType,
    deleteCategoryType
} from './category_types.js';
import {
    createTag,
    getTags,
    updateTag,
    deleteTag
} from './tags.js';
import { getAckSlaReport, getEstimationReport } from './support_sla.js';
import { getDashboardReport, getDashboardTickets } from './support_dashboard.js';
import { getRootCauseResolutionReport } from './rca_report.js';

// Support Tickets
supportApiRouter.post('/createSupportTicket', createSupportTicket);
supportApiRouter.post('/createSupportTicketMessage', createSupportTicketMessage);
supportApiRouter.get('/getSupportTickets', authenticateUser, getSupportTickets);
supportApiRouter.post('/updateSupportTicketStatus', updateSupportTicketStatus);
supportApiRouter.get('/getSupportTicketMessages', getSupportTicketMessages);
// Audit timeline for one ticket — every tracked change from
// support.support_ticket_timeline, oldest first.
supportApiRouter.get('/getTicketTimeline', authenticateUser, getTicketTimeline);
// Root cause / applied resolution. Mandatory for the categories in
// RCA_REQUIRED_CATEGORIES before a ticket can be moved to 'developer_closed'.
// The current values, the selectable options and the rca_required flag all come
// back with getSupportTickets, so there is no separate read endpoint.
supportApiRouter.put('/updateTicketRootCause', authenticateUser, updateTicketRootCause);
// Field support request / revoke. Adding the FIELD SUPPORT tag locks the
// ticket's status and pauses SLA accrual; removing it resumes the clock.
supportApiRouter.put('/setTicketFieldSupport', authenticateUser, setTicketFieldSupport);
supportApiRouter.get('/getDeviceHierarchy', getDeviceHierarchyByDeviceId);
supportApiRouter.post('/createAutoCloseMonitoringAlarm', createAutoCloseMonitoringAlarmRemote);
supportApiRouter.post('/sendSupportTicketReply', upload.array('images', 10), sendSupportTicketReply);
supportApiRouter.post('/updateSupportTicketAssignees', updateSupportTicketAssignees);
// Periskope-driven reassignment: a user replies in the ticket thread, we check
// whether their chat_id is registered as an owner of the ticket's device_type
// and either reassign + sync Jira, or post a rejection reply.
supportApiRouter.post('/reassignTicketByChat', reassignTicketByChat);
// Smoke-test endpoint for the Exotel call-escalation flow. Places a call to
// `primary`; if unanswered, the cloud function (StatusCallback) dials `fallback`.
// Body (Content-Type: application/json): { "primary": "<phone>", "fallback": "<phone>" }
// supportApiRouter.post('/exotelTestStart', startTestEscalation);
supportApiRouter.put('/updateTicketDeviceType', authenticateUser, updateTicketDeviceType);
// Change a ticket's priority by parent_message_id (resolves the ticket from its
// message_id or any thread reply). Updates all siblings, broadcasts
// PRIORITY_UPDATED to the dashboard, and replies in the Periskope ticket thread.
supportApiRouter.put('/updateSupportTicketPriority', updateSupportTicketPriority);
supportApiRouter.put('/updateSupportTicket', updateSupportTicket);
supportApiRouter.post('/sendSummaryReport', sendSummaryReport);
supportApiRouter.delete('/deleteSupportTickets', deleteSupportTickets);
supportApiRouter.put('/updateTicketCategory', updateTicketCategory);
supportApiRouter.put('/updateTicketTags', updateTicketTags);
supportApiRouter.put('/updateTicketEstimate', updateTicketEstimate);

// Assignee-wise SLA acknowledgement report
supportApiRouter.get('/getAckSlaReport', authenticateUser, getAckSlaReport);
// Assignee-wise estimation-date report
supportApiRouter.get('/getEstimationReport', authenticateUser, getEstimationReport);
// V2 dashboard payload — every panel shown in the daily PNG report
supportApiRouter.get('/getDashboardReport', authenticateUser, getDashboardReport);
// Tickets behind one dashboard tile — what a tile / chart click opens
supportApiRouter.get('/getDashboardTickets', authenticateUser, getDashboardTickets);
// Root Cause & Resolution panel — two bar lists for the selected product type,
// scoped to closed Bug tickets.
supportApiRouter.get('/getRootCauseResolutionReport', authenticateUser, getRootCauseResolutionReport);

// Support CRUD APIs
supportApiRouter.use('/users', usersApiRouter);
supportApiRouter.use('/farms', farmsApiRouter);
supportApiRouter.use('/groups', groupsApiRouter);
supportApiRouter.use('/product-types', productTypesApiRouter);
supportApiRouter.use('/product-owners', productOwnersApiRouter);
// Per-product-type master lists backing the root cause / resolution dropdowns.
// A cause or resolution must exist here before it can be set on a ticket.
supportApiRouter.use('/masters', rootCauseMastersApiRouter);
// Category Types
supportApiRouter.post('/createCategoryType', createCategoryType);
supportApiRouter.get('/getCategoryTypes', getCategoryTypes);
supportApiRouter.put('/updateCategoryType/:id', updateCategoryType);
supportApiRouter.delete('/deleteCategoryType/:id', deleteCategoryType);
// Tags
supportApiRouter.post('/createTag', createTag);
supportApiRouter.get('/getTags', getTags);
supportApiRouter.put('/updateTag/:id', updateTag);
supportApiRouter.delete('/deleteTag/:id', deleteTag);
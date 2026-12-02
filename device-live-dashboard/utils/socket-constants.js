// WebSocket event constants for support tickets
export const SOCKET_EVENTS = {
  // 
  TICKETS: 'tickets',
  getMessageEvent: (ticketId) => `ticket/${ticketId}/messages`
};

// Channel naming constants
export const SOCKET_CHANNELS = {
  getTicketChannel: () => `main_tickets`,
  getMessageChannel: (ticketId) => `ticket_messages`
};

// Action types for event data
export const TICKET_ACTIONS = {
  CREATED: 'created',
  STATUS_UPDATED: 'status_updated',
  ASSIGNEES_UPDATED: 'assignees_updated',
  DEVICE_TYPE_UPDATED: 'device_type_updated',
  ESTIMATION_DATE_UPDATED: 'estimation_date_updated',
  PRIORITY_UPDATED: 'priority_updated',
  ROOT_CAUSE_UPDATED: 'root_cause_updated',
  FIELD_SUPPORT_UPDATED: 'field_support_updated'
};

export const MESSAGE_ACTIONS = {
  CREATED: 'created'
};

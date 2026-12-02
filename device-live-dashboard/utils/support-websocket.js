import { logger } from '../interfaces/logger.js';
import { SOCKET_EVENTS, SOCKET_CHANNELS } from './socket-constants.js';

// WebSocket utility for support ticket broadcasts
export const supportWebSocket = {
  // Broadcast ticket creation/update
  broadcastTicketUpdate: (ticketId, data) => {
    try {
      if (global.io) {
        const eventType = SOCKET_EVENTS.TICKETS;
        global.io.emit(eventType, {
          ticketId,
          ...data,
          timestamp: new Date().toISOString()
        });
        logger.info(`Broadcasted ${eventType} for ticket ${ticketId}`);
      }
    } catch (error) {
      logger.error(`Error broadcasting ticket update: ${error.message}`);
    }
  },

  // Broadcast message creation/update
  broadcastMessageUpdate: (ticketId, data) => {
    try {
      if (global.io) {
        const eventType = SOCKET_EVENTS.getMessageEvent(ticketId);
        global.io.emit(eventType, {
          ticketId,
          ...data,
          timestamp: new Date().toISOString()
        });
        logger.info(`Broadcasted ${eventType} for ticket ${ticketId}`);
      }
    } catch (error) {
      logger.error(`Error broadcasting message update: ${error.message}`);
    }
  },

  // Join all tickets channel
  joinTicketsChannel: (socket) => {
    try {
      const channel = SOCKET_CHANNELS.getTicketChannel();
      socket.join(channel);
      logger.info(`Socket ${socket.id} joined channel: ${channel}`);
    } catch (error) {
      logger.error(`Error joining all tickets channel: ${error.message}`);
    }
  },

  // Join ticket channels
  joinTicketChannel: (socket, ticketId) => {
    try {
      const messageChannel = SOCKET_CHANNELS.getMessageChannel(ticketId);
      socket.join(messageChannel);
      logger.info(`Socket ${socket.id} joined channel: ${messageChannel}`);
    } catch (error) {
      logger.error(`Error joining ticket channels: ${error.message}`);
    }
  },

  // Leave all tickets channel
  leaveAllTicketsChannel: (socket) => {
    try {
      const channel = SOCKET_CHANNELS.getTicketChannel();
      socket.leave(channel);
      logger.info(`Socket ${socket.id} left channel: ${channel}`);
    } catch (error) {
      logger.error(`Error leaving all tickets channel: ${error.message}`);
    }
  },

  // Leave ticket channels
  leaveTicketChannel: (socket, ticketId) => {
    try {
      const messageChannel = SOCKET_CHANNELS.getMessageChannel(ticketId);
      socket.leave(messageChannel);
      logger.info(`Socket ${socket.id} left channel: ${messageChannel}`);
    } catch (error) {
      logger.error(`Error leaving ticket channels: ${error.message}`);
    }
  }
};

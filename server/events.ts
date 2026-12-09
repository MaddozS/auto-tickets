import { EventEmitter } from 'node:events';

export type ServerEventType =
  | 'whatsapp:state'
  | 'ticket:created'
  | 'ticket:updated'
  | 'ticket:deleted'
  | 'message:received'
  | 'queue:updated'
  | 'company:updated'
  | 'source:updated'
  | 'ignored-example:updated'
  | 'settings:updated';

export interface ServerEvent {
  type: ServerEventType;
  payload?: unknown;
  timestamp: string;
}

class AppEventBus extends EventEmitter {
  broadcast(type: ServerEventType, payload?: unknown) {
    const event: ServerEvent = {
      type,
      payload,
      timestamp: new Date().toISOString(),
    };
    this.emit('event', event);
  }
}

export const eventBus = new AppEventBus();
eventBus.setMaxListeners(100);

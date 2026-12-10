export interface OutboxMessage {
  id: string;
  type: string;
  aggregateId: string;
  payload: unknown;
}

/**
 * Delivers an outbox event to the message broker. Must be idempotent per `message.id`:
 * the relay may publish the same event again after a crash.
 */
export abstract class EventPublisher {
  abstract publish(message: OutboxMessage): Promise<void>;
}

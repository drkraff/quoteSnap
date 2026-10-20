import { parseRoomsJson, type QuoteRoom } from './rooms';

/**
 * Fields the open draft editor must copy from a live quote observe.
 *
 * Rooms live on the quote row (`rooms_json`), not the draft JSON. Opening
 * the editor while voice is still `ai_processing` reads an empty room list.
 * When the Quotes poller later writes the spoken rooms, the screen has to
 * apply this snapshot — `model.observe()` already fires; the editor used to
 * copy only status.
 */
export function liveDraftQuoteFields(record: {
  status: string;
  aiFailureStage?: string | null;
  roomsJson?: string | null;
}): {
  status: string;
  aiFailureStage: string | null;
  rooms: QuoteRoom[];
} {
  return {
    status: record.status,
    aiFailureStage: record.aiFailureStage ?? null,
    rooms: parseRoomsJson(record.roomsJson),
  };
}

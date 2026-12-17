import { ApiError } from '../api';
import { cabinetMutation, listPages } from './cabinet';

export type Conversation = { id: string; agent_id: string; created_at: string };
export type ChatStatus =
  'accepted' | 'generating' | 'completed' | 'no_answer' | 'failed' | 'cancelled';
export type ChatMessage = {
  id: string;
  conversation_id: string;
  status: ChatStatus;
  question: string;
  answer: string | null;
  created_at: string;
};
type ChatOperation = {
  operation_id: string;
  message_id: string;
  conversation_id: string;
  status: 'accepted' | 'generating';
};
type ChatResult = {
  message_id: string;
  conversation_id: string;
  status: 'completed' | 'no_answer';
  answer: string;
  remaining_requests: number;
  sources: { citation_id: string; display_name: string; locator: string; excerpt: string }[];
};
export type ChatReply = ChatOperation | ChatResult;

const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const text = (value: unknown, limit: number) =>
  typeof value === 'string' &&
  !!value.trim() &&
  !value.includes('\0') &&
  [...value].length <= limit;
const invalid = () => new ApiError(502, 'Не удалось прочитать данные чата. Повторите запрос.');
function conversation(value: Conversation, agent: string) {
  if (
    !value ||
    !id(value.id) ||
    value.agent_id !== agent ||
    !Number.isFinite(Date.parse(value.created_at))
  )
    throw invalid();
  return value;
}
function message(value: ChatMessage, conversationID: string) {
  if (
    !value ||
    !id(value.id) ||
    value.conversation_id !== conversationID ||
    !['accepted', 'generating', 'completed', 'no_answer', 'failed', 'cancelled'].includes(
      value.status,
    ) ||
    !text(value.question, 4000) ||
    !Number.isFinite(Date.parse(value.created_at)) ||
    (value.answer !== null && !text(value.answer, 10000)) ||
    (['completed', 'no_answer'].includes(value.status) && value.answer === null)
  )
    throw invalid();
  return value;
}
function reply(value: ChatReply, conversationID: string) {
  if (!value || !id(value.message_id) || value.conversation_id !== conversationID) throw invalid();
  if (value.status === 'accepted' || value.status === 'generating') {
    if (!('operation_id' in value) || !id(value.operation_id)) throw invalid();
  } else if (value.status === 'completed' || value.status === 'no_answer') {
    if (
      !text(value.answer, 10000) ||
      !Number.isSafeInteger(value.remaining_requests) ||
      value.remaining_requests < 0 ||
      !Array.isArray(value.sources) ||
      value.sources.some(
        (source) =>
          !source ||
          !id(source.citation_id) ||
          !text(source.display_name, 200) ||
          typeof source.locator !== 'string' ||
          source.locator.length > 200 ||
          typeof source.excerpt !== 'string' ||
          source.excerpt.length > 1000,
      )
    )
      throw invalid();
  } else throw invalid();
  return value;
}
export const chatApi = {
  async conversations(agent: string, signal?: AbortSignal) {
    return (
      await listPages<Conversation>(`/v1/agents/${encodeURIComponent(agent)}/conversations`, signal)
    ).map((value) => conversation(value, agent));
  },
  async create(agent: string, key: string) {
    return conversation(
      await cabinetMutation<Conversation>(
        `/v1/agents/${encodeURIComponent(agent)}/conversations`,
        'POST',
        key,
      ),
      agent,
    );
  },
  async history(conversationID: string, signal?: AbortSignal) {
    const values = (
      await listPages<ChatMessage>(
        `/v1/conversations/${encodeURIComponent(conversationID)}/messages`,
        signal,
      )
    ).map((value) => message(value, conversationID));
    return [...new Map(values.map((value) => [value.id, value])).values()];
  },
  async send(agent: string, conversationID: string, message: string, key: string) {
    if (!text(message, 4000))
      throw new ApiError(
        400,
        'Вопрос должен содержать от 1 до 4000 символов и не содержать недопустимых символов.',
      );
    return reply(
      await cabinetMutation<ChatReply>(
        `/v1/agents/${encodeURIComponent(agent)}/test-chat/messages`,
        'POST',
        key,
        { conversation_id: conversationID, message, stream: false },
        { timeoutMs: 25000 },
      ),
      conversationID,
    );
  },
};

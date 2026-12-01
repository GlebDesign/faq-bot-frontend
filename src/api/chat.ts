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

export const chatApi = {
  conversations: (agent: string, signal?: AbortSignal) =>
    listPages<Conversation>(`/v1/agents/${encodeURIComponent(agent)}/conversations`, signal),
  create: (agent: string, key: string) =>
    cabinetMutation<Conversation>(
      `/v1/agents/${encodeURIComponent(agent)}/conversations`,
      'POST',
      key,
    ),
  history: (conversation: string, signal?: AbortSignal) =>
    listPages<ChatMessage>(
      `/v1/conversations/${encodeURIComponent(conversation)}/messages`,
      signal,
    ),
  send: (agent: string, conversation: string, message: string, key: string) =>
    cabinetMutation<ChatReply>(
      `/v1/agents/${encodeURIComponent(agent)}/test-chat/messages`,
      'POST',
      key,
      {
        conversation_id: conversation,
        message,
        stream: false,
      },
    ),
};

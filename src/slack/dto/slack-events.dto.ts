export type SlackEventType = 'url_verification' | 'event_callback';

export interface SlackEventEnvelope {
  token?: string;
  team_id?: string;
  api_app_id?: string;
  type: SlackEventType;
  event?: SlackAppMentionEvent | SlackMessageEvent;
  event_id?: string;
  event_time?: number;
  challenge?: string;
}

export interface SlackAppMentionEvent {
  type: 'app_mention';
  user: string;
  text: string;
  ts: string;
  channel: string;
  event_ts: string;
  thread_ts?: string;
}

export interface SlackMessageEvent {
  type: 'message';
  user: string;
  text: string;
  ts: string;
  channel: string;
  event_ts: string;
  thread_ts?: string;
  bot_id?: string;
}

/**
 * Shared types for LLM messages across all screens.
 */

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | Array<{
    type: 'text' | 'image_url' | 'input_audio' | 'video_url'
    text?: string
    image_url?: { url: string }
    input_audio?: { format: string; data: string }
    /** A video path (or data URL); the native side samples its frames. */
    video_url?: { url: string }
  }>
  reasoning_content?: string
  tool_call_id?: string
  tool_calls?: any[]
}

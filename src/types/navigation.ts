import type { NavigatorScreenParams } from '@react-navigation/native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs'

export type TabParamList = {
  HomeTab: { editAppCode?: string; editAppName?: string; editProjectId?: string; loadProjectId?: string } | undefined
  ModelTab: undefined
  ServerTab: undefined
  SettingsTab: undefined
}

export type RootStackParamList = {
  MainTabs: NavigatorScreenParams<TabParamList>
  TextCompletion: undefined
  ParallelDecoding: undefined
  Multimodal: undefined
  ToolCalling: undefined
  Embeddings: undefined
  TTS: undefined
  Bench: undefined
  StressTest: undefined
  MTPSpeculative: undefined
  Decision: undefined
  StructuredOutput: undefined
  ExamplesGallery: undefined
  ServerLogs: undefined
  APISetup: undefined
  Vm: undefined
  Terminal: undefined
  ChatHistory: undefined
  ModelSettings: undefined
  AppGallery: undefined
  AppViewer: { htmlCode: string; name?: string }
  AppGenSettings: undefined
}

export type RootStackScreenProps<T extends keyof RootStackParamList> =
  NativeStackScreenProps<RootStackParamList, T>

export type TabScreenProps<T extends keyof TabParamList> =
  BottomTabScreenProps<TabParamList, T>

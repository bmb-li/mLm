import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { useTheme } from '../contexts/ThemeContext'
import MainTabNavigator from './MainTabNavigator'
import ExamplesGalleryScreen from '../screens/ExamplesGalleryScreen'
import ServerLogsScreen from '../screens/ServerLogsScreen'
import APISetupScreen from '../screens/APISetupScreen'
import VmScreen from '../screens/VmScreen'
import TerminalScreen from '../screens/TerminalScreen'
import MultimodalScreen from '../screens/MultimodalScreen'
import TextCompletionScreen from '../screens/TextCompletionScreen'
import ToolCallsScreen from '../screens/ToolCallsScreen'
import ParallelDecodingScreen from '../screens/ParallelDecodingScreen'
import EmbeddingScreen from '../screens/EmbeddingScreen'
import TTSScreen from '../screens/TTSScreen'
import AppGalleryScreen from '../screens/AppGalleryScreen'
import AppViewerScreen from '../screens/AppViewerScreen'
import AppGenSettingsScreen from '../screens/AppGenSettingsScreen'
import BenchScreen from '../screens/BenchScreen'
import StressTestScreen from '../screens/StressTestScreen'
import MTPSpeculativeScreen from '../screens/MTPSpeculativeScreen'
import DecisionScreen from '../screens/DecisionScreen'
import StructuredOutputScreen from '../screens/StructuredOutputScreen'
import type { RootStackParamList } from '../types/navigation'

const Stack = createNativeStackNavigator<RootStackParamList>()

export default function RootNavigator() {
  const { theme } = useTheme()

  return (
    <Stack.Navigator
      id={undefined as any}
      screenOptions={{
        headerStyle: {
          backgroundColor: theme.colors.headerBackground,
        },
        headerTintColor: theme.colors.headerText,
        headerTitleStyle: {
          fontWeight: '600',
          color: theme.colors.headerText,
        },
        contentStyle: {
          backgroundColor: theme.colors.background,
        },
      }}
    >
      <Stack.Screen
        name="MainTabs"
        component={MainTabNavigator}
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="ExamplesGallery"
        component={ExamplesGalleryScreen}
        options={{ title: 'More Tests' }}
      />
      <Stack.Screen
        name="Multimodal"
        component={MultimodalScreen}
        options={{ title: 'Multimodal' }}
      />
      <Stack.Screen
        name="TextCompletion"
        component={TextCompletionScreen}
        options={{ title: 'Text Completion' }}
      />
      <Stack.Screen
        name="ToolCalling"
        component={ToolCallsScreen}
        options={{ title: 'Tool Calls' }}
      />
      <Stack.Screen
        name="ParallelDecoding"
        component={ParallelDecodingScreen}
        options={{ title: 'Parallel Decoding' }}
      />
      <Stack.Screen
        name="Embeddings"
        component={EmbeddingScreen}
        options={{ title: 'Embedding' }}
      />
      <Stack.Screen
        name="TTS"
        component={TTSScreen}
        options={{ title: 'Text to Speech' }}
      />
      <Stack.Screen
        name="Bench"
        component={BenchScreen}
        options={{ title: 'Benchmark' }}
      />
      <Stack.Screen
        name="StressTest"
        component={StressTestScreen}
        options={{ title: 'Stress Test' }}
      />
      <Stack.Screen
        name="MTPSpeculative"
        component={MTPSpeculativeScreen}
        options={{ title: 'MTP Speculative' }}
      />
      <Stack.Screen
        name="Decision"
        component={DecisionScreen}
        options={{ title: 'Decision Models' }}
      />
      <Stack.Screen
        name="StructuredOutput"
        component={StructuredOutputScreen}
        options={{ title: 'Structured Output' }}
      />
      <Stack.Screen
        name="ServerLogs"
        component={ServerLogsScreen}
        options={{ title: 'Server Logs' }}
      />
      <Stack.Screen
        name="APISetup"
        component={APISetupScreen}
        options={{ title: 'API Setup Guide' }}
      />
      <Stack.Screen
        name="Vm"
        component={VmScreen}
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="Terminal"
        component={TerminalScreen}
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="AppGallery"
        component={AppGalleryScreen}
        options={{ title: '应用画廊' }}
      />
      <Stack.Screen
        name="AppViewer"
        component={AppViewerScreen}
        options={{ headerShown: false }}
      />
      <Stack.Screen
        name="AppGenSettings"
        component={AppGenSettingsScreen}
        options={{ headerShown: false }}
      />
    </Stack.Navigator>
  )
}

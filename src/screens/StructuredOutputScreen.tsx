import React, { useCallback, useMemo, useRef, useState } from 'react'
import {
  View,
  Text,
  TextInput,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  Alert,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import ContextParamsModal from '../components/ContextParamsModal'
import CompletionParamsModal from '../components/CompletionParamsModal'
import { MinimalModelPicker } from '../components/MinimalModelPicker'
import { MaskedProgress } from '../components/MaskedProgress'
import { StopButton } from '../components/StopButton'
import { createThemedStyles } from '../styles/commonStyles'
import { useTheme } from '../contexts/ThemeContext'
import { useI18n } from '../contexts/I18nContext'
import type { ContextParams, CompletionParams } from '../utils/storage'
import { loadCompletionParams } from '../utils/storage'
import { initLlama } from '../../modules/llama.rn/src' // import 'llama.rn'
import {
  useStoredCompletionParams,
  useStoredContextParams,
  useStoredCustomModels,
} from '../hooks/useStoredSetting'
import { useExampleContext } from '../hooks/useExampleContext'
import { useExampleScreenHeader } from '../hooks/useExampleScreenHeader'

const DEFAULT_PROMPT =
  'Extract the task details from this request: Remind me to call Alex tomorrow at 9 AM about the quarterly launch checklist. Mark it as high priority.'

const DEFAULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', description: 'Short task title' },
    assignee: { type: 'string', description: 'Person responsible for the task' },
    due_date: { type: 'string', description: 'Natural language due date or time' },
    priority: { type: 'string', enum: ['low', 'medium', 'high'] },
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['title', 'assignee', 'due_date', 'priority', 'tags'],
}

const SYSTEM_PROMPT = 'Return only a JSON object that satisfies the provided schema.'

const formatJson = (value: unknown) => JSON.stringify(value, null, 2)

const tryFormatJsonText = (text: string) => {
  try {
    return formatJson(JSON.parse(text))
  } catch {
    return text
  }
}

/**
 * JSON Schema constrained generation, the port of llama.rn's
 * StructuredOutputScreen: `response_format: { type: 'json_schema', strict }`
 * makes the grammar accept only documents of the edited schema, so the output
 * is always parseable.
 */
export default function StructuredOutputScreen({ navigation }: { navigation: any }) {
  const { theme } = useTheme()
  const { t } = useI18n()
  const themedStyles = createThemedStyles(theme.colors)
  const styles = createStyles(theme, themedStyles)
  const insets = useSafeAreaInsets()

  const [prompt, setPrompt] = useState(DEFAULT_PROMPT)
  const [schemaText, setSchemaText] = useState(formatJson(DEFAULT_SCHEMA))
  const [rawOutput, setRawOutput] = useState('')
  const [parsedOutput, setParsedOutput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isGenerating, setIsGenerating] = useState(false)
  const [showContextParamsModal, setShowContextParamsModal] = useState(false)
  const [showCompletionParamsModal, setShowCompletionParamsModal] = useState(false)
  const streamedTextRef = useRef('')

  const {
    context,
    initProgress,
    isModelReady,
    replaceContext,
    setInitProgress,
  } = useExampleContext()
  const { value: contextParams, setValue: setContextParams } =
    useStoredContextParams()
  const { value: completionParams, setValue: setCompletionParams } =
    useStoredCompletionParams()
  const { value: customModels } = useStoredCustomModels()

  // Text LLMs only — the JSON grammar needs a chat-capable backbone.
  const availableModels = useMemo(
    () =>
      (customModels || []).filter(m => (m.localPath || '').includes('/llm/')),
    [customModels],
  )

  const handleSaveContextParams = (params: ContextParams) => {
    setContextParams(params)
  }

  const handleSaveCompletionParams = (params: CompletionParams) => {
    setCompletionParams(params)
  }

  const handleReset = useCallback(() => {
    setPrompt(DEFAULT_PROMPT)
    setSchemaText(formatJson(DEFAULT_SCHEMA))
    setRawOutput('')
    setParsedOutput('')
  }, [])

  useExampleScreenHeader({
    navigation,
    isModelReady,
    readyActions: [
      { key: 'reset', iconName: 'refresh', onPress: handleReset },
      {
        key: 'completion-settings',
        iconName: 'cog-outline',
        onPress: () => setShowCompletionParamsModal(true),
      },
    ],
    setupActions: [
      {
        key: 'context-settings',
        iconName: 'cog-outline',
        onPress: () => setShowContextParamsModal(true),
      },
    ],
  })

  const initializeModel = async (modelPath: string) => {
    try {
      setIsLoading(true)
      setInitProgress(0)
      const llamaContext = await initLlama(
        {
          model: modelPath,
          use_mlock: true,
          ...(contextParams || {}),
        },
        progress => setInitProgress(progress),
      )
      await replaceContext(llamaContext)
      setInitProgress(100)
    } catch (error: any) {
      Alert.alert(t.examples.error, `Failed to initialize model: ${error.message}`)
    } finally {
      setIsLoading(false)
      setInitProgress(0)
    }
  }

  const handleGenerate = async () => {
    if (!context || isGenerating) return

    let schema: object
    try {
      schema = JSON.parse(schemaText)
    } catch (error: any) {
      Alert.alert(t.examples.structuredSchemaInvalid, error.message)
      return
    }

    setRawOutput('')
    setParsedOutput('')
    streamedTextRef.current = ''
    setIsGenerating(true)

    try {
      const completionParameters =
        completionParams || (await loadCompletionParams())
      const result = await context.completion(
        {
          ...completionParameters,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: prompt },
          ],
          response_format: {
            type: 'json_schema' as const,
            json_schema: { strict: true, schema },
          },
          temperature: completionParameters.temperature ?? 0.2,
          enable_thinking: false,
        },
        data => {
          const text = data.content || data.token || ''
          streamedTextRef.current =
            data.content || streamedTextRef.current + text
          setRawOutput(streamedTextRef.current)
        },
      )

      const output = result.content || result.text || streamedTextRef.current
      setRawOutput(output)
      setParsedOutput(tryFormatJsonText(output))
    } catch (error: any) {
      Alert.alert(
        t.examples.error,
        `Failed to generate structured output: ${error?.message ?? error}`,
      )
    } finally {
      setIsGenerating(false)
    }
  }

  if (!isModelReady) {
    return (
      <>
        <MinimalModelPicker
          description={t.examples.structuredOutputDesc}
          models={availableModels}
          onLoad={model =>
            initializeModel((model.localPath || '').replace(/^file:\/\//, ''))
          }
          emptyHint={t.examples.structuredNoModel}
          modelCategoryHint="模型 → 可用模型"
          isLoading={isLoading}
          initProgress={initProgress}
        />

        <ContextParamsModal
          visible={showContextParamsModal}
          onClose={() => setShowContextParamsModal(false)}
          onSave={handleSaveContextParams}
        />

        <MaskedProgress
          visible={isLoading}
          text={t.examples.initializing.replace(
            '{progress}',
            String(initProgress),
          )}
          progress={initProgress}
          showProgressBar={initProgress > 0}
        />
      </>
    )
  }

  return (
    <View style={styles.container}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 80 }]}
      >
        <View style={styles.section}>
          <Text style={styles.label}>{t.examples.structuredPromptLabel}</Text>
          <TextInput
            style={[styles.textArea, styles.promptInput]}
            multiline
            value={prompt}
            onChangeText={setPrompt}
            editable={!isGenerating}
            autoCorrect={false}
            autoCapitalize="sentences"
            placeholderTextColor={theme.colors.textSecondary}
          />
        </View>

        <View style={styles.section}>
          <Text style={styles.label}>{t.examples.structuredSchemaLabel}</Text>
          <TextInput
            style={[styles.textArea, styles.schemaInput]}
            multiline
            value={schemaText}
            onChangeText={setSchemaText}
            editable={!isGenerating}
            autoCorrect={false}
            autoComplete="off"
            autoCapitalize="none"
            keyboardType="ascii-capable"
            placeholderTextColor={theme.colors.textSecondary}
          />
        </View>

        <TouchableOpacity
          style={[
            styles.actionButton,
            (!prompt || isGenerating) && styles.actionButtonDisabled,
          ]}
          onPress={handleGenerate}
          disabled={!prompt || isGenerating}
        >
          <Text style={styles.actionButtonText}>
            {isGenerating
              ? t.examples.structuredGenerating
              : t.examples.structuredGenerate}
          </Text>
        </TouchableOpacity>

        <View style={styles.section}>
          <Text style={styles.label}>{t.examples.structuredParsedLabel}</Text>
          <Text style={styles.outputText}>
            {parsedOutput || t.examples.structuredParsedEmpty}
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.label}>{t.examples.structuredRawLabel}</Text>
          <Text style={styles.outputText}>
            {rawOutput || t.examples.structuredRawEmpty}
          </Text>
        </View>
      </ScrollView>

      <StopButton context={context} insets={insets} isLoading={isGenerating} />

      <CompletionParamsModal
        visible={showCompletionParamsModal}
        onClose={() => setShowCompletionParamsModal(false)}
        onSave={handleSaveCompletionParams}
      />
    </View>
  )
}

const createStyles = (
  theme: ReturnType<typeof useTheme>['theme'],
  themedStyles: ReturnType<typeof createThemedStyles>,
) =>
  StyleSheet.create({
    container: themedStyles.container,
    scroll: { flex: 1 },
    content: { padding: 16 },
    section: { marginBottom: 16 },
    label: {
      color: theme.colors.text,
      fontSize: 16,
      fontWeight: '600',
      marginBottom: 8,
    },
    textArea: {
      backgroundColor: theme.colors.inputBackground,
      borderColor: theme.colors.border,
      borderRadius: 8,
      borderWidth: 1,
      color: theme.colors.text,
      fontSize: 13,
      padding: 12,
      textAlignVertical: 'top',
    },
    promptInput: { minHeight: 96 },
    schemaInput: { minHeight: 260 },
    actionButton: {
      alignItems: 'center',
      backgroundColor: theme.colors.primary,
      borderRadius: 8,
      marginBottom: 16,
      padding: 14,
    },
    actionButtonDisabled: { backgroundColor: theme.colors.disabled },
    actionButtonText: {
      color: theme.colors.white,
      fontSize: 16,
      fontWeight: '700',
    },
    outputText: {
      backgroundColor: theme.colors.card,
      borderColor: theme.colors.border,
      borderRadius: 8,
      borderWidth: 1,
      color: theme.colors.text,
      fontSize: 13,
      lineHeight: 18,
      minHeight: 96,
      padding: 12,
    },
  })

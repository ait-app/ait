import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ArrowUpRight } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { useIsMutating, useMutation } from "@tanstack/react-query";
import {
  PermissionOutcomeUnknownError,
  type DaemonClient,
} from "@ait/client/internal/daemon-client";
import type {
  AgentPermissionAction,
  AgentPermissionResponse,
  ToolCallDetail,
} from "@ait/protocol/agent-types";
import { permissionPresentation } from "@/agent-controls/ait-labels";
import { respondToQuestionWithTimeout } from "@/agent-stream/question-response";
import { PlanCard } from "@/components/plan-card";
import { QuestionFormCard } from "@/components/question-form-card";
import { parseQuestionFormQuestions } from "@/components/question-form-card-core";
import { ToolCallDetailsContent } from "@/components/tool-call-details";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Button } from "@/components/ui/button";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import type { PendingPermission } from "@/types/shared";
import { toErrorMessage } from "@/utils/error-messages";

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

/**
 * How an action is drawn: the request's primary allow action is the one filled button, other
 * allow actions are outlined, and deny actions are plain text. None of them is coloured green
 * or red; the request itself is the state.
 */
type PermissionActionEmphasis = "primary" | "outline" | "ghost";

function permissionActionEmphasis(action: AgentPermissionAction): PermissionActionEmphasis {
  if (action.behavior === "deny") return "ghost";
  return action.variant === "primary" ? "primary" : "outline";
}

const primaryForegroundColorMapping = (theme: Theme) => ({ color: theme.colors.primaryForeground });

function actionButtonStyle(emphasis: PermissionActionEmphasis) {
  if (emphasis === "primary") return permissionStyles.optionButtonPrimary;
  if (emphasis === "outline") return permissionStyles.optionButtonOutline;
  return null;
}

function actionTextStyle(emphasis: PermissionActionEmphasis) {
  if (emphasis === "primary") return permissionStyles.optionTextPrimary;
  if (emphasis === "outline") return permissionStyles.optionTextOutline;
  return null;
}

interface PermissionActionButtonProps {
  action: AgentPermissionAction;
  isRespondingAction: boolean;
  isResponding: boolean;
  testID: string;
  onPress: (action: AgentPermissionAction) => void;
}

function PermissionActionButton({
  action,
  isRespondingAction,
  isResponding,
  testID,
  onPress,
}: PermissionActionButtonProps) {
  const handlePress = useCallback(() => onPress(action), [onPress, action]);
  const emphasis = permissionActionEmphasis(action);
  const pressableStyle = useCallback(
    ({ pressed, hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      permissionStyles.optionButton,
      actionButtonStyle(emphasis),
      hovered && emphasis !== "primary" ? permissionStyles.optionButtonHovered : null,
      pressed ? permissionStyles.optionButtonPressed : null,
    ],
    [emphasis],
  );
  return (
    <Pressable
      accessibilityRole="button"
      testID={testID}
      style={pressableStyle}
      onPress={handlePress}
      disabled={isResponding}
    >
      {isResponding && isRespondingAction ? (
        <ThemedLoadingSpinner
          size="small"
          uniProps={emphasis === "primary" ? primaryForegroundColorMapping : mutedIconColorMapping}
        />
      ) : (
        <Text style={[permissionStyles.optionText, actionTextStyle(emphasis)]}>{action.label}</Text>
      )}
    </Pressable>
  );
}

export function PermissionRequestCard({
  permission,
  client,
  panel = false,
  compact = false,
  onOpenDetails,
  onOpenSession,
}: {
  panel?: boolean;
  compact?: boolean;
  onOpenDetails?: () => void;
  onOpenSession?: () => void;
  permission: PendingPermission;
  client: DaemonClient | null;
}) {
  const { t } = useTranslation();
  const isMobile = useIsCompactFormFactor();

  const { request } = permission;
  const presentation = useMemo(() => permissionPresentation(request, t), [request, t]);
  const mismatchedRequester = Boolean(
    request.requestingAgentId && request.requestingAgentId !== permission.agentId,
  );
  const responseTargetAgentId = request.requestingAgentId
    ? (request.ownerAgentId ?? null)
    : (request.ownerAgentId ?? permission.agentId);
  const responseRequestingAgentId =
    request.requestingAgentId ??
    (request.ownerAgentId && request.ownerAgentId !== permission.agentId
      ? permission.agentId
      : undefined);
  const openSession = onOpenSession ?? onOpenDetails;
  const isPlanRequest = request.kind === "plan";
  const isCommand = request.name === "commandExecution";
  const title = isPlanRequest
    ? t("agentStream.permission.plan")
    : isCommand && (!presentation.title || presentation.title === request.name)
      ? t("taskBoard.runCommand")
      : (presentation.title ?? request.name ?? t("agentStream.permission.required"));
  const description = presentation.description ?? "";
  // Kept apart from the description, which replaces the input in the compact summary.
  const decisionReason = request.metadata?.decisionReason;
  const reason = (
    <>
      {typeof decisionReason === "string" ? (
        <Text testID="permission-request-reason" style={permissionStyles.description}>
          {decisionReason}
        </Text>
      ) : null}
      {/* Without this the request looks like the session's mode was ignored. */}
      {request.metadata?.bypassSafetyCheck === true ? (
        <Text testID="permission-request-safety-note" style={permissionStyles.description}>
          {t("agentStream.permission.bypassSafetyCheck", {
            mode: t("schedules.modeLabels.bypass"),
          })}
        </Text>
      ) : null}
    </>
  );
  const resolvedToolCallDetail = useMemo<ToolCallDetail>(() => {
    // Unrecognized command arguments fall through to the raw input so none are hidden.
    if (
      request.name === "commandExecution" &&
      typeof request.input?.command === "string" &&
      Object.keys(request.input).every((key) =>
        ["command", "cwd", "threadId", "turnId", "itemId"].includes(key),
      )
    ) {
      return {
        type: "shell",
        command: request.input.command,
        ...(typeof request.input.cwd === "string" ? { cwd: request.input.cwd } : {}),
      };
    }
    return (
      request.detail ?? {
        type: "unknown" as const,
        input: request.input ?? null,
        output: null,
      }
    );
  }, [request.name, request.detail, request.input]);
  const resolvedActions = useMemo((): AgentPermissionAction[] => {
    if (request.kind === "question") {
      return [];
    }
    if (presentation.actions?.length) {
      return presentation.actions;
    }
    return [
      {
        id: "reject",
        label: t("agentStream.permission.deny"),
        behavior: "deny",
        variant: "danger",
        intent: "dismiss",
      },
      {
        id: "accept",
        label: isPlanRequest
          ? t("agentStream.permission.implement")
          : t("agentStream.permission.accept"),
        behavior: "allow",
        variant: "primary",
      },
    ];
  }, [isPlanRequest, presentation.actions, request.kind, t]);

  const planMarkdown = useMemo(() => {
    const planFromMetadata =
      typeof request.metadata?.planText === "string" ? request.metadata.planText : undefined;
    if (planFromMetadata) {
      return planFromMetadata;
    }
    const candidate = request.input?.["plan"];
    if (typeof candidate === "string") {
      return candidate;
    }
    return undefined;
  }, [request]);

  const mutationKey = ["permission-response", permission.agentId, request.id];
  const pendingResponses = useIsMutating({ mutationKey });
  const operation = useSyncExternalStore(
    useCallback(
      (listener) => client?.permissionResponses?.subscribe(listener) ?? (() => {}),
      [client],
    ),
    () => client?.permissionResponses?.snapshot(permission.agentId, request.id),
  );
  const permissionMutation = useMutation({
    mutationKey,
    networkMode: "always",
    retry: false,
    mutationFn: async (input: {
      agentId: string;
      requestingAgentId?: string;
      requestId: string;
      response: AgentPermissionResponse;
    }) => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      if (request.kind === "question") {
        return respondToQuestionWithTimeout(client, input);
      }
      if (input.requestingAgentId) {
        return client.respondToPermissionAndWait(
          input.agentId,
          input.requestId,
          input.response,
          undefined,
          { requestingAgentId: input.requestingAgentId },
        );
      }
      return client.respondToPermissionAndWait(input.agentId, input.requestId, input.response);
    },
  });
  const {
    reset: resetPermissionMutation,
    mutateAsync: respondToPermission,
    isPending: isOwnResponsePending,
  } = permissionMutation;
  const isResponding = isOwnResponsePending || pendingResponses > 0;
  const uncertain = operation
    ? operation.phase === "uncertain"
    : permissionMutation.error instanceof PermissionOutcomeUnknownError;
  const blocked =
    !responseTargetAgentId ||
    isResponding ||
    uncertain ||
    operation?.phase === "confirmed" ||
    permissionMutation.isSuccess;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!isResponding) return;
    const timer = setTimeout(
      () => setSlow(true),
      Math.max(0, 5_000 - (Date.now() - (operation?.startedAt ?? permissionMutation.submittedAt))),
    );
    return () => clearTimeout(timer);
  }, [isResponding, operation?.startedAt, permissionMutation.submittedAt]);

  const [respondingActionId, setRespondingActionId] = useState<string | null>(null);

  useEffect(() => {
    resetPermissionMutation();
    setRespondingActionId(null);
  }, [permission.request.id, resetPermissionMutation]);
  const handleResponse = useCallback(
    (response: AgentPermissionResponse) => {
      if (!responseTargetAgentId) return;
      if (request.kind !== "question" && blocked) return;
      if (request.kind !== "question")
        client?.permissionResponses?.remember(permission.agentId, request);
      respondToPermission({
        agentId: responseTargetAgentId,
        ...(responseRequestingAgentId ? { requestingAgentId: responseRequestingAgentId } : {}),
        requestId: permission.request.id,
        response,
      }).catch((error) => {
        if (error instanceof PermissionOutcomeUnknownError) return;
        console.error("[PermissionRequestCard] Failed to respond to permission:", error);
      });
    },
    [
      permission.agentId,
      permission.request.id,
      responseRequestingAgentId,
      responseTargetAgentId,
      respondToPermission,
      blocked,
      client,
      request,
    ],
  );
  const handleActionPress = useCallback(
    (action: AgentPermissionAction) => {
      setRespondingActionId(action.id);
      if (action.behavior === "allow") {
        handleResponse({
          behavior: "allow",
          selectedActionId: action.id,
        });
        return;
      }
      handleResponse({
        behavior: "deny",
        selectedActionId: action.id,
        message: "Denied by user",
      });
    },
    [handleResponse],
  );

  const optionsContainerStyle = useMemo(
    () => [
      permissionStyles.optionsContainer,
      !isMobile && permissionStyles.optionsContainerDesktop,
    ],
    [isMobile],
  );

  if (mismatchedRequester) {
    return null;
  }

  if (compact && request.kind === "question") {
    const questions = parseQuestionFormQuestions(request.input);
    return (
      <View style={permissionStyles.compact}>
        <Text style={permissionStyles.compactSummary} numberOfLines={3}>
          {questions?.map((question) => question.question).join(" · ") || description || title}
        </Text>
        <Button
          size="xs"
          variant="outline"
          leftIcon={ArrowUpRight}
          onPress={onOpenDetails}
          testID="task-answer"
          disabled={!client}
        >
          {t("taskBoard.answer")}
        </Button>
      </View>
    );
  }

  if (request.kind === "question") {
    return (
      <QuestionFormCard
        permission={permission}
        onRespond={handleResponse}
        isResponding={isResponding || !client || permissionMutation.isSuccess}
        responseError={
          permissionMutation.variables?.requestId === permission.request.id && !isResponding
            ? permissionMutation.error?.message
            : null
        }
      />
    );
  }

  const footer = (
    <>
      {!panel && !compact ? (
        <Text testID="permission-request-question" style={permissionStyles.question}>
          {t("agentStream.permission.question")}
        </Text>
      ) : null}

      {slow || uncertain ? (
        <Text accessibilityLiveRegion="polite" style={permissionStyles.description}>
          {t(
            uncertain
              ? "agentStream.permission.unconfirmed"
              : "agentStream.permission.waitingForHost",
          )}
        </Text>
      ) : null}
      {uncertain ? (
        <View style={optionsContainerStyle}>
          <Button
            size="sm"
            variant="outline"
            disabled={!client || operation?.checking}
            onPress={() => {
              void client?.permissionResponses
                ?.check(permission.agentId, request.id)
                .catch(() => {});
            }}
          >
            {t("agentStream.permission.checkStatus")}
          </Button>
          {openSession ? (
            <Button size="sm" variant="outline" onPress={openSession}>
              {t("agentStream.permission.viewSession")}
            </Button>
          ) : null}
        </View>
      ) : null}
      {permissionMutation.isError && !uncertain && operation?.phase !== "confirmed" ? (
        <Text accessibilityRole="alert" style={permissionStyles.error}>
          {toErrorMessage(permissionMutation.error)}
        </Text>
      ) : null}
      <View style={compact ? permissionStyles.compactOptions : optionsContainerStyle}>
        {resolvedActions.map((action) => {
          const emphasis = permissionActionEmphasis(action);
          const isRespondingAction = respondingActionId === action.id;
          let testID: string;
          if (action.behavior === "deny") testID = "permission-request-deny";
          else if (action.id === "accept" || action.id === "implement")
            testID = "permission-request-accept";
          else testID = `permission-request-action-${action.id}`;

          if (panel || compact) {
            // The task board lists many requests, so its compact cards fill no button.
            const buttonEmphasis = compact && emphasis === "primary" ? "outline" : emphasis;
            return (
              <Button
                key={action.id}
                variant={buttonEmphasis === "primary" ? "default" : buttonEmphasis}
                size={compact && !isMobile ? "xs" : "sm"}
                style={
                  buttonEmphasis === "primary" ? permissionStyles.optionButtonPrimary : undefined
                }
                textStyle={
                  buttonEmphasis === "primary" ? permissionStyles.optionTextPrimary : undefined
                }
                testID={testID}
                loading={isResponding && isRespondingAction}
                disabled={!client || blocked}
                onPress={() => handleActionPress(action)}
              >
                {action.label}
              </Button>
            );
          }
          return (
            <PermissionActionButton
              key={action.id}
              action={action}
              isRespondingAction={isRespondingAction}
              isResponding={blocked || !client}
              testID={testID}
              onPress={handleActionPress}
            />
          );
        })}
      </View>
    </>
  );

  if (compact) {
    const summary =
      resolvedToolCallDetail.type === "shell"
        ? resolvedToolCallDetail.command
        : planMarkdown || description || (request.input ? JSON.stringify(request.input) : "");
    return (
      <View style={permissionStyles.compact}>
        <Pressable
          onPress={onOpenDetails}
          accessibilityRole="button"
          accessibilityLabel={t("taskBoard.details")}
          style={permissionStyles.compactSummaryButton}
        >
          <Text style={permissionStyles.compactSummary} numberOfLines={3}>
            <Text style={permissionStyles.compactTitle}>{title}</Text>
            {summary && summary !== title ? ` · ${summary}` : ""}
          </Text>
        </Pressable>
        {reason}
        {footer}
      </View>
    );
  }

  if (isPlanRequest && planMarkdown) {
    return (
      <PlanCard
        title={title}
        description={description}
        text={planMarkdown}
        outcome="pending"
        footer={footer}
        testID="permission-plan-card"
        disableOuterSpacing
      />
    );
  }

  return (
    <View style={panel ? permissionStyles.panel : permissionStyles.container}>
      <Text style={permissionStyles.title}>{title}</Text>

      {description ? <Text style={permissionStyles.description}>{description}</Text> : null}
      {reason}

      {planMarkdown ? (
        <PlanCard
          title={t("agentStream.permission.proposedPlan")}
          text={planMarkdown}
          testID="permission-plan-card"
          disableOuterSpacing
        />
      ) : null}

      {/* The shell detail renders only the command, so the chat card names the directory itself. */}
      {!panel && resolvedToolCallDetail.type === "shell" && resolvedToolCallDetail.cwd ? (
        <Text selectable testID="permission-request-cwd" style={permissionStyles.cwd}>
          {resolvedToolCallDetail.cwd}
        </Text>
      ) : null}

      {!isPlanRequest ? (
        <ToolCallDetailsContent detail={resolvedToolCallDetail} maxHeight={200} />
      ) : null}

      {footer}
    </View>
  );
}

const permissionStyles = StyleSheet.create((theme) => ({
  compact: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[2],
    gap: theme.spacing[2],
    alignItems: "flex-start",
  },
  compactOptions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[1.5] },
  // Raw JSON and paths have no spaces; let them wrap inside the card instead of overflowing it.
  compactSummaryButton: { alignSelf: "stretch", minWidth: 0 },
  compactSummary: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
  compactTitle: { fontWeight: theme.fontWeight.semibold },
  panel: { gap: theme.spacing[3] },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.base },
  container: {
    marginVertical: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.spacing[2],
    borderWidth: 1,
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
  },
  title: {
    fontSize: theme.fontSize.base,
    lineHeight: 22,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  description: {
    fontSize: theme.fontSize.base,
    lineHeight: 20,
    color: theme.colors.foregroundMuted,
  },
  cwd: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  section: {
    gap: theme.spacing[2],
  },
  sectionTitle: {
    fontSize: theme.fontSize.sm,
  },
  question: {
    fontSize: theme.fontSize.base,
    marginTop: theme.spacing[1],
    marginBottom: theme.spacing[1],
    color: theme.colors.foregroundMuted,
  },
  optionsContainer: {
    gap: theme.spacing[2],
  },
  optionsContainerDesktop: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-start",
    alignItems: "center",
    width: "100%",
  },
  optionButton: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    alignItems: "center",
    borderWidth: theme.borderWidth[1],
    backgroundColor: "transparent",
    borderColor: "transparent",
  },
  optionButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  optionButtonPrimary: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  optionButtonOutline: {
    borderColor: theme.colors.borderAccent,
  },
  optionButtonPressed: {
    opacity: 0.9,
  },
  optionText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  optionTextPrimary: {
    color: theme.colors.primaryForeground,
    fontWeight: theme.fontWeight.semibold,
  },
  optionTextOutline: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
}));

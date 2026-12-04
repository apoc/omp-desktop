/* app/use-bridge-snapshot.jsx — custom hooks that decouple the App
   component from the cross-cutting effects:
   - useBridgeSnapshot:  subscribes to OMP_BRIDGE.onUpdate and routes the
                         snapshot fields into a setter map.
   - useThemeEffect:     reflects tweaks state onto <html> classes /
                         CSS custom properties. Shortcuts dispatch is handled
                         by useKeymapDispatch in app/use-keymap.jsx. */

const { NULL_MODEL: _UB_NULL_MODEL, DEFAULT_PROFILE_ID: _UB_DEFAULT_PROFILE_ID } = window;

function useBridgeSnapshot(bridge, setters) {
  React.useEffect(() => {
    if (!bridge) return undefined;
    const unsub = bridge.onUpdate((snap) => {
      setters.setMessages(snap.messages);
      setters.setStreaming(snap.isStreaming);
      setters.setCtx(snap.ctx);
      setters.setKanban(snap.kanban);
      setters.setPlanMeta(snap.planMeta);
      setters.setModels(snap.models);
      setters.setActivity(snap.activity);
      setters.setSparkline(snap.sparkline);
      setters.setModelState(snap.model || _UB_NULL_MODEL);
      // Applied even when null: a new tab has no level until its first
      // get_state, and keeping the previous tab's would show it as this tab's.
      setters.setThinkingLevel(snap.thinkingLevel ?? null);
      setters.setSessions(snap.sessions ?? []);
      setters.setPromptHistory(snap.promptHistory ?? []);
      setters.setSubagents(snap.subagents);
      setters.setSubagentTranscripts(snap.subagentTranscripts ?? {});
      setters.setQueue(snap.queue);
      setters.setQueueSending(snap.queueSending);
      setters.setGoal(snap.goal);
      setters.setExtWidgets(snap.extWidgets);
      setters.setLiveVoice(snap.liveVoice ?? null);
      setters.setDictation(snap.dictation ?? null);
      setters.setCodexLogin(snap.codexLogin ?? null);
      setters.setDictationCompleted(snap.dictationCompleted ?? []);
      setters.setProfiles(snap.profiles ?? []);
      setters.setStartupProfileId(snap.startupProfileId ?? _UB_DEFAULT_PROFILE_ID);
      setters.setRecentProjects(snap.recentProjects ?? []);
      setters.setNoTabProfileId(snap.noTabProfileId ?? _UB_DEFAULT_PROFILE_ID);
      setters.setWorkspaceNotes(snap.workspaceNotes ?? []);
      setters.setApprovalModes(snap.approvalModes ?? null);
      setters.setCloseConfirm(snap.closeConfirm ?? null);
      setters.setRestartingTab(snap.restartingTab ?? null);
      // Compacted history (#85) and the transcript cap its row's room is
      // measured against.
      setters.setOlderHistory(snap.olderHistory ?? null);
      setters.setTranscriptMax(snap.transcriptMax ?? 0);
      if (snap.activeSessionId) setters.setActiveSessionId(snap.activeSessionId);
    });
    return unsub;
  }, [bridge]);
}

function useThemeEffect(t, projectPath) {
  React.useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("density-cozy", "density-compact", "density-dense");
    root.classList.add(`density-${t.density}`);
    if (t.monoChat) root.classList.add("mono-chat");
    else            root.classList.remove("mono-chat");
    root.classList.toggle("chat-stream", t.chatStyle === "stream");
    // The accent override and its three derived tokens (app/accent.js), so
    // focus rings, glows and the xterm selection follow it. Cleared first:
    // an accent equal to the theme's own keeps the theme's hand-tuned set.
    // A project's own theme/accent wins for the tab that is rendered
    // (app/project-appearance.js); the global pair is the fallback.
    const appearance = window.OMP_PROJECT_APPEARANCE.resolve(t, projectPath);
    window.OMP_ACCENT.applyThemeTokens(root, appearance.theme, appearance.accent);
    if (t.fontSize) root.style.fontSize = `${t.fontSize}%`;
  }, [t.theme, t.accent, t.projectAppearance, projectPath, t.density, t.monoChat, t.chatStyle, t.fontSize]);
}


Object.assign(window, { useBridgeSnapshot, useThemeEffect });

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RealtimeChannel, User } from '@supabase/supabase-js';
import {
  Eraser,
  Highlighter,
  Lightbulb,
  LogOut,
  Maximize2,
  Minimize2,
  Moon,
  PaintBucket,
  PenTool,
  Share2,
  Sun,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  BOT_NAMES,
  BRUSH_SIZES,
  DIFFICULTY_BONUS,
  ROOM_VIBES,
  SIGILS,
  SWATCHES,
  type CareerStats,
  type ChatMessage,
  type ChatTone,
  type DoodleSnapshot,
  type DrawPoint,
  type DrawTool,
  type Player,
  type ScopeId,
  type Sigil,
  type StrokeAction,
  type WordEntry,
} from './types/game';
import { wordEngine } from './data/wordEngine';
import { getArtForWord } from './data/sketchArt';
import { sfx } from './lib/audio';
import { captureCanvasSnapshot } from './lib/canvasUtils';
import { sb } from './lib/supabaseClient';
import {
  containsProfanity,
  extractRoomCode,
  formatWordLength,
  levenshtein,
  maskWordDisplay,
  sanitizeHandle,
} from './lib/fuzzy';
import { LoomaLogo } from './components/LoomaLogo';
import { DrawingCanvas } from './components/DrawingCanvas';
import { LobbyScreen } from './components/LobbyScreen';
import { PodiumModal } from './components/PodiumModal';
import {
  AccountModal,
  CreateRoomModal,
  DiscoveryModal,
  FriendsModal,
  LeaveConfirmModal,
  MatchmakingModal,
  PlayerActionModal,
  RoomLobbyModal,
  WordPickerModal,
  type ConnectedPeer,
} from './components/GameModals';

const PROFILE_KEY = 'looma_live_profile_v3';
const CAREER_KEY = 'looma_career_v3';

interface CloudFriendRow {
  id: string;
  peerId: string;
  name: string;
  sigil: Sigil;
  level: number;
  status: string;
  isIncoming: boolean;
}

interface FloatingPop {
  id: number;
  text: string;
}

function getSigilForName(name: string): Sigil {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % 997;
  return SIGILS[hash % SIGILS.length];
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function loadCareer(): CareerStats {
  try {
    const raw = JSON.parse(localStorage.getItem(CAREER_KEY) || 'null');
    if (raw) return raw as CareerStats;
  } catch {
    // Ignore
  }
  return {
    gamesPlayed: 0,
    wins: 0,
    wordsDiscovered: 0,
    bestScore: 0,
    bestStreak: 0,
    dayStreak: 0,
    lastPlayedDate: '',
  };
}

export default function App() {
  // ---- Persistent Profile & Preferences ----
  const [isDark, setIsDark] = useState(true);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [playerName, setPlayerName] = useState('Player');
  const [selectedSigil, setSelectedSigil] = useState<Sigil>(SIGILS[0]);
  const [userLevel, setUserLevel] = useState(1);
  const [userXp, setUserXp] = useState(20);
  const [career, setCareer] = useState<CareerStats>(() => loadCareer());
  const [selectedScopes, setSelectedScopes] = useState<'all' | ScopeId[]>('all');

  // ---- Cloud / Social ----
  const [sbUser, setSbUser] = useState<User | null>(null);
  const [cloudConnected, setCloudConnected] = useState(false);
  const [handleStatus, setHandleStatus] = useState<'ok' | 'taken' | 'offline'>('offline');
  const [handleStatusText, setHandleStatusText] = useState('Checking...');
  const [suggestedHandle, setSuggestedHandle] = useState('');
  const [friends, setFriends] = useState<string[]>([]);
  const [incomingReqs, setIncomingReqs] = useState<string[]>([]);
  const [sentReqs, setSentReqs] = useState<string[]>([]);
  const [cloudFriendRows, setCloudFriendRows] = useState<CloudFriendRow[]>([]);
  const [squadMembers, setSquadMembers] = useState<string[]>([]);

  // ---- Screens & Modals ----
  const [screen, setScreen] = useState<'lobby' | 'game'>('lobby');
  const [showFriends, setShowFriends] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [showCreateRoom, setShowCreateRoom] = useState(false);
  const [showRoomLobby, setShowRoomLobby] = useState(false);
  const [showMatchmaking, setShowMatchmaking] = useState(false);
  const [mmShowAiOption, setMmShowAiOption] = useState(false);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const [actionPlayer, setActionPlayer] = useState<Player | null>(null);

  // ---- Room & Multiplayer State ----
  const [roomCode, setRoomCode] = useState(() => 'LOOMA-' + Math.random().toString(36).slice(2, 6).toUpperCase());
  const [roomName, setRoomName] = useState('Night Sketch Squad');
  const [roomStatusText, setRoomStatusText] = useState('Connecting...');
  const [roomStatusTone, setRoomStatusTone] = useState<'live' | 'wait' | 'err'>('wait');
  const [connectedPeers, setConnectedPeers] = useState<ConnectedPeer[]>([]);
  const [myId, setMyId] = useState('you');
  const [mpMode, setMpMode] = useState<'solo' | 'host' | 'client'>('solo');

  // ---- Active Game State ----
  const [players, setPlayers] = useState<Player[]>([]);
  const [drawerIndex, setDrawerIndex] = useState(0);
  const [currentRound, setCurrentRound] = useState(1);
  const [totalRounds, setTotalRounds] = useState(3);
  const [turnDuration, setTurnDuration] = useState(75);
  const [timerSeconds, setTimerSeconds] = useState(75);
  const [activeWord, setActiveWord] = useState<WordEntry | null>(null);
  const [revealedIndices, setRevealedIndices] = useState<Set<number>>(new Set());
  const [scopeHintVisible, setScopeHintVisible] = useState(false);
  const [turnActive, setTurnActive] = useState(false);
  const [userGuessed, setUserGuessed] = useState(false);
  const [actions, setActions] = useState<StrokeAction[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [guessInput, setGuessInput] = useState('');
  const [mutedIds, setMutedIds] = useState<Set<string>>(new Set());
  const [kickVotes, setKickVotes] = useState<Record<string, string[]>>({});
  const [snapshots, setSnapshots] = useState<DoodleSnapshot[]>([]);
  const [burstKey, setBurstKey] = useState(0);
  const [floatingPops, setFloatingPops] = useState<FloatingPop[]>([]);
  const [reactionToasts, setReactionToasts] = useState<FloatingPop[]>([]);
  const [bannerToast, setBannerToast] = useState<string | null>(null);
  const [keyboardCompact, setKeyboardCompact] = useState(false);

  // ---- Drawing Tools ----
  const [activeTool, setActiveTool] = useState<DrawTool>('pen');
  const [activeColor, setActiveColor] = useState(SWATCHES[2]);
  const [activeSize, setActiveSize] = useState(BRUSH_SIZES[1]);

  // ---- Turn Overlay Modals ----
  const [pickerChoices, setPickerChoices] = useState<WordEntry[] | null>(null);
  const [pickerSecs, setPickerSecs] = useState(12);
  const [discovery, setDiscovery] = useState<{
    word: WordEntry;
    reason: string;
    secs: number;
    snapshot: DoodleSnapshot | null;
  } | null>(null);
  const [showPodium, setShowPodium] = useState(false);

  // ---- Mutable Refs for Timers & Realtime Callbacks ----
  const channelRef = useRef<RealtimeChannel | null>(null);
  const playersRef = useRef<Player[]>([]);
  const drawerIndexRef = useRef(0);
  const currentRoundRef = useRef(1);
  const totalRoundsRef = useRef(3);
  const turnDurationRef = useRef(75);
  const timerSecondsRef = useRef(75);
  const turnEndsAtRef = useRef(0);
  const activeWordRef = useRef<WordEntry | null>(null);
  const revealedRef = useRef<Set<number>>(new Set());
  const scopeHintRef = useRef(false);
  const turnActiveRef = useRef(false);
  const actionsRef = useRef<StrokeAction[]>([]);
  const mpModeRef = useRef<'solo' | 'host' | 'client'>('solo');
  const myIdRef = useRef('you');
  const hostIdRef = useRef<string | null>(null);
  const roomCodeRef = useRef(roomCode);
  const roomNameRef = useRef(roomName);
  const customWordsRef = useRef<string[]>([]);
  const isDarkRef = useRef(isDark);
  const guessInputRef = useRef<HTMLInputElement | null>(null);
  const sbUserIdRef = useRef<string | null>(null);
  const verifiedHandleRef = useRef('');
  const popSeqRef = useRef(1);
  const lastDrawSendRef = useRef(0);
  const kickVotesRef = useRef<Record<string, string[]>>({});
  const mutedRef = useRef<Set<string>>(new Set());
  const connectedPeersRef = useRef<ConnectedPeer[]>([]);
  const clientConnsRef = useRef<Map<string, Player>>(new Map());
  const screenRef = useRef<'lobby' | 'game'>('lobby');
  const showRoomLobbyRef = useRef(false);
  const showMatchmakingRef = useRef(false);
  const mmNoAiRef = useRef(false);
  const lastMatchOptsRef = useRef<{
    name: string;
    rounds: number;
    duration: number;
    customWords: string[];
    isSolo: boolean;
  }>({ name: 'Starlight Drift', rounds: 3, duration: 75, customWords: [], isSolo: true });

  const turnIntervalRef = useRef<number | null>(null);
  const pickerIntervalRef = useRef<number | null>(null);
  const discoveryIntervalRef = useRef<number | null>(null);
  const botTimeoutsRef = useRef<number[]>([]);
  const mmTimeoutRef = useRef<number | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const saveHandleTimerRef = useRef<number | null>(null);

  // Sync refs
  playersRef.current = players;
  drawerIndexRef.current = drawerIndex;
  currentRoundRef.current = currentRound;
  totalRoundsRef.current = totalRounds;
  turnDurationRef.current = turnDuration;
  timerSecondsRef.current = timerSeconds;
  activeWordRef.current = activeWord;
  revealedRef.current = revealedIndices;
  scopeHintRef.current = scopeHintVisible;
  turnActiveRef.current = turnActive;
  actionsRef.current = actions;
  mpModeRef.current = mpMode;
  myIdRef.current = myId;
  roomCodeRef.current = roomCode;
  roomNameRef.current = roomName;
  isDarkRef.current = isDark;
  kickVotesRef.current = kickVotes;
  mutedRef.current = mutedIds;
  connectedPeersRef.current = connectedPeers;
  screenRef.current = screen;
  showRoomLobbyRef.current = showRoomLobby;
  showMatchmakingRef.current = showMatchmaking;

  const toast = useCallback((msg: string) => {
    setBannerToast(msg);
    window.setTimeout(() => {
      setBannerToast((curr) => (curr === msg ? null : curr));
    }, 2300);
  }, []);

  const spawnReaction = useCallback((text: string) => {
    const id = popSeqRef.current++;
    setReactionToasts((prev) => [...prev.slice(-3), { id, text }]);
    window.setTimeout(() => {
      setReactionToasts((prev) => prev.filter((item) => item.id !== id));
    }, 2050);
  }, []);

  const spawnScorePop = useCallback((text: string) => {
    const id = popSeqRef.current++;
    setFloatingPops((prev) => [...prev.slice(-2), { id, text }]);
    window.setTimeout(() => {
      setFloatingPops((prev) => prev.filter((item) => item.id !== id));
    }, 1350);
  }, []);

  const addChat = useCallback((sender: string, text: string, tone: ChatTone = 'normal') => {
    setChat((prev) => [
      ...prev.slice(-80),
      { id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, sender, text, tone },
    ]);
  }, []);

  // Scroll chat to bottom
  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [chat]);

  // Apply theme to <html>
  useEffect(() => {
    const html = document.documentElement;
    html.classList.toggle('dark', isDark);
    html.classList.toggle('light', !isDark);
    const meta = document.getElementById('metaThemeColor');
    if (meta) meta.setAttribute('content', isDark ? '#06080f' : '#f5f7fb');
  }, [isDark]);

  // Load saved local profile on mount
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
      if (saved) {
        if (typeof saved.level === 'number') setUserLevel(saved.level);
        if (typeof saved.xp === 'number') setUserXp(saved.xp);
        if (typeof saved.dark === 'boolean') setIsDark(saved.dark);
        if (Array.isArray(saved.friends)) setFriends(saved.friends);
        if (Array.isArray(saved.incomingRequests)) setIncomingReqs(saved.incomingRequests);
        if (Array.isArray(saved.sentRequests)) setSentReqs(saved.sentRequests);
        if (typeof saved.name === 'string' && saved.name.trim()) setPlayerName(saved.name);
        if (saved.sigilId) {
          const found = SIGILS.find((s) => s.id === saved.sigilId);
          if (found) setSelectedSigil(found);
        }
      }
    } catch {
      // Ignore
    }
  }, []);

  // Save profile whenever changed
  const persistLocalProfile = useCallback(
    (overrides?: { name?: string; sigil?: Sigil; level?: number; xp?: number; dark?: boolean }) => {
      try {
        localStorage.setItem(
          PROFILE_KEY,
          JSON.stringify({
            name: overrides?.name ?? playerName,
            level: overrides?.level ?? userLevel,
            xp: overrides?.xp ?? userXp,
            dark: overrides?.dark ?? isDark,
            sigilId: (overrides?.sigil ?? selectedSigil).id,
            friends,
            incomingRequests: incomingReqs,
            sentRequests: sentReqs,
          })
        );
      } catch {
        // Ignore
      }
    },
    [playerName, userLevel, userXp, isDark, selectedSigil, friends, incomingReqs, sentReqs]
  );

  useEffect(() => {
    persistLocalProfile();
  }, [persistLocalProfile]);

  const updateCareer = useCallback((fn: (prev: CareerStats) => CareerStats) => {
    setCareer((prev) => {
      const next = fn(prev);
      try {
        localStorage.setItem(CAREER_KEY, JSON.stringify(next));
      } catch {
        // Ignore
      }
      return next;
    });
  }, []);

  const addXp = useCallback(
    (amount: number) => {
      setUserXp((prevXp) => {
        let xp = prevXp + amount;
        setUserLevel((prevLv) => {
          let lv = prevLv;
          while (xp >= 100 && lv < 100) {
            xp -= 100;
            lv += 1;
            sfx.victory();
            addChat('Studio', `Level Up! You reached Level ${lv}.`, 'system');
          }
          setPlayers((ps) =>
            ps.map((p) => (p.id === myIdRef.current ? { ...p, level: lv } : p))
          );
          return lv;
        });
        return xp;
      });
    },
    [addChat]
  );

  // Mobile keyboard compact handling
  useEffect(() => {
    const baseH = { value: window.innerHeight || 800 };
    const sync = () => {
      const vvH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
      if (vvH > baseH.value) baseH.value = vvH;
      setKeyboardCompact(window.innerWidth < 1024 && vvH < baseH.value * 0.84);
    };
    window.visualViewport?.addEventListener('resize', sync);
    window.addEventListener('resize', sync);
    return () => {
      window.visualViewport?.removeEventListener('resize', sync);
      window.removeEventListener('resize', sync);
    };
  }, []);

  // Fullscreen listener
  useEffect(() => {
    const onFs = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = useCallback(() => {
    sfx.tap();
    try {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {
          toast('Full screen is unavailable here.');
        });
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    } catch {
      toast('Full screen is unavailable here.');
    }
  }, [toast]);

  const toggleTheme = useCallback(() => {
    sfx.tap();
    setIsDark((d) => !d);
  }, []);

  const toggleSound = useCallback(() => {
    setAudioEnabled((prev) => {
      const next = !prev;
      sfx.enabled = next;
      if (next) sfx.join();
      return next;
    });
  }, []);

  const clearAllTimers = useCallback(() => {
    if (turnIntervalRef.current) {
      clearInterval(turnIntervalRef.current);
      turnIntervalRef.current = null;
    }
    if (pickerIntervalRef.current) {
      clearInterval(pickerIntervalRef.current);
      pickerIntervalRef.current = null;
    }
    if (discoveryIntervalRef.current) {
      clearInterval(discoveryIntervalRef.current);
      discoveryIntervalRef.current = null;
    }
    if (mmTimeoutRef.current) {
      clearTimeout(mmTimeoutRef.current);
      mmTimeoutRef.current = null;
    }
    botTimeoutsRef.current.forEach((id) => clearTimeout(id));
    botTimeoutsRef.current = [];
  }, []);

  // ---- Supabase Sync Helpers ----
  const syncProfileToCloud = useCallback(
    async (rawName: string, sigilId = selectedSigil.id, lv = userLevel, xp = userXp) => {
      const uid = sbUserIdRef.current;
      const cleaned = sanitizeHandle(rawName);
      if (!sb || !uid) {
        setHandleStatus('offline');
        setHandleStatusText(`Local: @${cleaned}`);
        return;
      }

      let desired = cleaned;
      if (desired.toLowerCase() === 'player') {
        desired = 'Player_' + uid.slice(0, 4);
      }

      try {
        const { data: existing } = await sb
          .from('profiles')
          .select('id, username')
          .ilike('username', desired)
          .neq('id', uid)
          .limit(1);

        if (existing && existing.length > 0) {
          const sug = `${desired.slice(0, 12)}_${Math.floor(100 + Math.random() * 900)}`;
          setSuggestedHandle(sug);
          setHandleStatus('taken');
          setHandleStatusText('Name taken');
          return;
        }

        const { error } = await sb
          .from('profiles')
          .upsert({ id: uid, username: desired, sigil_id: sigilId, level: lv, xp }, { onConflict: 'id' });

        if (error) {
          if (error.code === '23505') {
            setSuggestedHandle(`${desired.slice(0, 12)}_${Math.floor(100 + Math.random() * 900)}`);
            setHandleStatus('taken');
            setHandleStatusText('Name taken');
          } else {
            setHandleStatus('offline');
            setHandleStatusText('Sync paused');
          }
          return;
        }

        verifiedHandleRef.current = desired;
        if (cleaned.toLowerCase() === 'player') setPlayerName(desired);
        setHandleStatus('ok');
        setHandleStatusText(`✓ @${desired}`);
      } catch {
        setHandleStatus('offline');
        setHandleStatusText('Offline');
      }
    },
    [selectedSigil.id, userLevel, userXp]
  );

  const loadCloudFriends = useCallback(async () => {
    const uid = sbUserIdRef.current;
    if (!sb || !uid) return;
    try {
      const { data: rows } = await sb
        .from('friendships')
        .select('id, requester_id, addressee_id, status')
        .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`);
      if (!Array.isArray(rows)) return;

      const peerIds = Array.from(
        new Set(rows.map((r) => (r.requester_id === uid ? r.addressee_id : r.requester_id)))
      );
      const profMap: Record<string, { username: string; sigil_id: string; level: number }> = {};
      if (peerIds.length > 0) {
        const { data: profs } = await sb
          .from('profiles')
          .select('id, username, sigil_id, level')
          .in('id', peerIds);
        for (const p of profs || []) {
          profMap[p.id] = p;
        }
      }

      const mapped: CloudFriendRow[] = rows.map((r) => {
        const isIncoming = r.addressee_id === uid;
        const pid = isIncoming ? r.requester_id : r.addressee_id;
        const prof = profMap[pid];
        return {
          id: r.id,
          peerId: pid,
          name: prof ? prof.username : 'Player',
          sigil: prof
            ? SIGILS.find((s) => s.id === prof.sigil_id) || getSigilForName(prof.username)
            : SIGILS[0],
          level: prof ? prof.level : 1,
          status: r.status,
          isIncoming,
        };
      });

      setCloudFriendRows(mapped);
      setFriends(mapped.filter((r) => r.status === 'accepted').map((r) => r.name));
      setIncomingReqs(
        mapped.filter((r) => r.status === 'pending' && r.isIncoming).map((r) => r.name)
      );
      setSentReqs(
        mapped.filter((r) => r.status === 'pending' && !r.isIncoming).map((r) => r.name)
      );
    } catch {
      // Ignore
    }
  }, []);

  const initSupabase = useCallback(async () => {
    if (!sb) {
      setCloudConnected(false);
      setHandleStatus('offline');
      setHandleStatusText('Local mode');
      return;
    }
    try {
      let {
        data: { session },
      } = await sb.auth.getSession();
      if (!session) {
        const anon = await sb.auth.signInAnonymously();
        session = anon.data?.session ?? null;
      }
      if (!session?.user) {
        setCloudConnected(false);
        setHandleStatus('offline');
        setHandleStatusText('Local mode');
        return;
      }

      setSbUser(session.user);
      sbUserIdRef.current = session.user.id;
      setCloudConnected(true);
      if (mpModeRef.current === 'solo') {
        setMyId(session.user.id);
        myIdRef.current = session.user.id;
      }

      const { data: prof } = await sb
        .from('profiles')
        .select('*')
        .eq('id', session.user.id)
        .maybeSingle();

      if (prof) {
        const nameToUse = prof.username || playerName;
        const lvToUse = Math.max(userLevel, prof.level || 1);
        const sigToUse = SIGILS.find((s) => s.id === prof.sigil_id) || selectedSigil;
        setPlayerName(nameToUse);
        setUserLevel(lvToUse);
        setSelectedSigil(sigToUse);
        verifiedHandleRef.current = nameToUse;
        setHandleStatus('ok');
        setHandleStatusText(`✓ @${nameToUse}`);
      } else {
        await syncProfileToCloud(playerName);
      }

      await loadCloudFriends();
    } catch {
      setCloudConnected(false);
      setHandleStatus('offline');
      setHandleStatusText('Local mode');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Broadcast helpers
  const mpBroadcast = useCallback((payload: Record<string, unknown>) => {
    if (!channelRef.current) return;
    try {
      void channelRef.current.send({
        type: 'broadcast',
        event: 'game',
        payload: { ...payload, _from: myIdRef.current },
      });
    } catch {
      // Ignore
    }
  }, []);

  const mpSendTo = useCallback(
    (targetId: string, payload: Record<string, unknown>) => {
      mpBroadcast({ ...payload, _to: targetId });
    },
    [mpBroadcast]
  );

  const mpSendToHost = useCallback(
    (payload: Record<string, unknown>) => {
      mpBroadcast({ ...payload, _to: hostIdRef.current || 'HOST' });
    },
    [mpBroadcast]
  );

  const mpCleanup = useCallback(() => {
    try {
      if (sb && sbUserIdRef.current && roomCodeRef.current) {
        void sb
          .from('room_players')
          .delete()
          .eq('room_code', roomCodeRef.current)
          .eq('user_id', sbUserIdRef.current);
      }
      if (channelRef.current && sb) {
        void sb.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    } catch {
      // Ignore
    }
    clientConnsRef.current.clear();
    setConnectedPeers([]);
    setMpMode('solo');
    mpModeRef.current = 'solo';
    hostIdRef.current = null;
    const id = sbUserIdRef.current || 'you';
    setMyId(id);
    myIdRef.current = id;
  }, []);

  // ---- Share URL Helper ----
  const getShareUrl = useCallback(() => {
    try {
      if (window.location.protocol.startsWith('http')) {
        const u = new URL(window.location.href);
        u.searchParams.set('room', roomCodeRef.current);
        return u.toString();
      }
    } catch {
      // Ignore
    }
    return `https://looma.play/?room=${roomCodeRef.current}`;
  }, []);

  const copyShareUrl = useCallback(() => {
    sfx.select();
    const url = getShareUrl();
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(url)
        .then(() => toast(`Room link copied (${roomCodeRef.current})`))
        .catch(() => toast(`Code: ${roomCodeRef.current}`));
    } else {
      toast(`Code: ${roomCodeRef.current}`);
    }
  }, [getShareUrl, toast]);

  // ---- Game Core Functions ----

  const recordCareerEnd = useCallback(
    (finalPlayers: Player[]) => {
      const me = finalPlayers.find((p) => p.id === myIdRef.current);
      if (!me) return;
      const ranked = finalPlayers.slice().sort((a, b) => b.score - a.score);
      const won = ranked[0]?.id === me.id;
      const today = todayKey();
      updateCareer((prev) => {
        const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        const dayStreak =
          prev.lastPlayedDate === today
            ? prev.dayStreak
            : prev.lastPlayedDate === yesterday
              ? prev.dayStreak + 1
              : 1;
        return {
          gamesPlayed: prev.gamesPlayed + 1,
          wins: prev.wins + (won ? 1 : 0),
          wordsDiscovered: prev.wordsDiscovered + snapshots.length,
          bestScore: Math.max(prev.bestScore, me.score),
          bestStreak: Math.max(prev.bestStreak, me.bestStreak),
          dayStreak,
          lastPlayedDate: today,
        };
      });
    },
    [snapshots.length, updateCareer]
  );

  const showFinalPodium = useCallback(
    (overridePlayers?: Player[]) => {
      clearAllTimers();
      turnActiveRef.current = false;
      setTurnActive(false);
      setPickerChoices(null);
      setDiscovery(null);
      const list = overridePlayers || playersRef.current;
      if (overridePlayers) setPlayers(overridePlayers);
      recordCareerEnd(list);
      if (mpModeRef.current === 'host') {
        mpBroadcast({
          type: 'PODIUM',
          players: list,
          roomName: roomNameRef.current,
          totalRounds: totalRoundsRef.current,
        });
      }
      addXp(30);
      setShowPodium(true);
      sfx.victory();
    },
    [addXp, clearAllTimers, mpBroadcast, recordCareerEnd]
  );

  const finishTurn = useCallback(
    (reason: string, overrideWord?: WordEntry, overridePlayers?: Player[]) => {
      if (!turnActiveRef.current && !overrideWord) return;
      clearAllTimers();
      turnActiveRef.current = false;
      setTurnActive(false);

      const wordObj = overrideWord || activeWordRef.current;
      if (!wordObj) return;

      const list = overridePlayers || playersRef.current;
      const drawer = list[drawerIndexRef.current];
      const guessedCount = list.filter((p) => p.guessed).length;

      const dataUrl = actionsRef.current.length
        ? captureCanvasSnapshot(actionsRef.current, isDarkRef.current)
        : '';

      const snap: DoodleSnapshot | null = dataUrl
        ? {
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            word: wordObj.word,
            scope: wordObj.scope,
            artist: drawer?.name || 'Artist',
            fact: wordObj.fact,
            dataUrl,
            guessedCount,
          }
        : null;

      if (snap) {
        setSnapshots((prev) => [...prev.slice(-11), snap]);
      }

      if (mpModeRef.current === 'host' && !overrideWord) {
        mpBroadcast({
          type: 'TURN_END',
          reason,
          wordObj,
          players: list,
          usedWords: wordEngine.getUsedWordsInSession(),
        });
      }

      setDiscovery({ word: wordObj, reason, secs: 5, snapshot: snap });
      sfx.discovery();

      let left = 5;
      discoveryIntervalRef.current = window.setInterval(() => {
        left -= 1;
        setDiscovery((curr) => (curr ? { ...curr, secs: Math.max(0, left) } : null));
        if (left <= 0) {
          if (discoveryIntervalRef.current) {
            clearInterval(discoveryIntervalRef.current);
            discoveryIntervalRef.current = null;
          }
          if (mpModeRef.current !== 'client') {
            advanceAfterDiscoveryRef.current();
          } else {
            setDiscovery(null);
          }
        }
      }, 1000);
    },
    [clearAllTimers, mpBroadcast]
  );

  const checkAllGuessed = useCallback(
    (list: Player[]) => {
      const guessers = list.filter((_, idx) => idx !== drawerIndexRef.current);
      if (guessers.length > 0 && guessers.every((p) => p.guessed)) {
        finishTurn('Everyone guessed it!', undefined, list);
      }
    },
    [finishTurn]
  );

  const launchActiveTurn = useCallback(
    (wordObj: WordEntry, customDrawerIdx?: number, customDuration?: number) => {
      wordEngine.markWordUsed(wordObj.word, wordObj.scope);

      const dIdx = customDrawerIdx ?? drawerIndexRef.current;
      const dur = customDuration ?? turnDurationRef.current;
      drawerIndexRef.current = dIdx;
      setDrawerIndex(dIdx);
      setActiveWord(wordObj);
      activeWordRef.current = wordObj;
      setTurnActive(true);
      turnActiveRef.current = true;
      setTimerSeconds(dur);
      timerSecondsRef.current = dur;
      turnEndsAtRef.current = Date.now() + dur * 1000;
      setRevealedIndices(new Set());
      revealedRef.current = new Set();
      setScopeHintVisible(false);
      scopeHintRef.current = false;

      const drawer = playersRef.current[dIdx];
      addChat(
        'Studio',
        `${drawer?.name || 'Artist'} is drawing now! (${formatWordLength(wordObj.word)} letters)`,
        'system'
      );

      if (drawer?.id === myIdRef.current) {
        guessInputRef.current?.blur();
      }

      if (mpModeRef.current === 'host') {
        mpBroadcast({
          type: 'TURN_ACTIVE',
          wordObj,
          turnDuration: dur,
          drawerIndex: dIdx,
          usedWords: wordEngine.getUsedWordsInSession(),
        });
      }

      if (mpModeRef.current !== 'client') {
        let letter1Done = false;
        let letter2Done = false;
        let scopeDone = false;

        turnIntervalRef.current = window.setInterval(() => {
          if (!turnActiveRef.current) return;
          const remaining = Math.max(0, Math.ceil((turnEndsAtRef.current - Date.now()) / 1000));
          setTimerSeconds(remaining);
          timerSecondsRef.current = remaining;

          if (!scopeDone && remaining <= Math.floor(dur * 0.55)) {
            scopeDone = true;
            scopeHintRef.current = true;
            setScopeHintVisible(true);
            sfx.close();
          }

          const revealLetter = () => {
            const w = activeWordRef.current;
            if (!w) return;
            const hidden: number[] = [];
            for (let i = 0; i < w.word.length; i++) {
              if (w.word[i] !== ' ' && w.word[i] !== '-' && !revealedRef.current.has(i)) {
                hidden.push(i);
              }
            }
            if (hidden.length > 2) {
              const pick = hidden[Math.floor(Math.random() * hidden.length)];
              const next = new Set(revealedRef.current);
              next.add(pick);
              revealedRef.current = next;
              setRevealedIndices(next);
              sfx.close();
            }
          };

          if (!letter1Done && remaining <= Math.floor(dur * 0.62)) {
            letter1Done = true;
            revealLetter();
          }
          if (!letter2Done && remaining <= Math.floor(dur * 0.32)) {
            letter2Done = true;
            revealLetter();
          }

          if (remaining <= 5 && remaining > 0) {
            sfx.tick();
          }

          if (mpModeRef.current === 'host') {
            mpBroadcast({
              type: 'TIMER_SYNC',
              timerSeconds: remaining,
              revealed: Array.from(revealedRef.current),
              scopeHint: scopeHintRef.current,
            });
          }

          if (remaining <= 0) {
            finishTurn('Time is up!');
          }
        }, 500);
      }
    },
    [addChat, finishTurn, mpBroadcast]
  );

  const animateBotDrawing = useCallback(
    (wordObj: WordEntry, drawer: Player) => {
      const art = getArtForWord(wordObj.word, wordObj.scope);
      let stepDelay = 550;

      art.forEach((part, pIndex) => {
        const tId = window.setTimeout(() => {
          if (!turnActiveRef.current) return;
          const strokeId = `bot_${Date.now()}_${pIndex}`;
          const baseAction: StrokeAction = {
            id: strokeId,
            tool: 'pen',
            color: part.color,
            size: part.size,
            points: [],
          };
          setActions((prev) => [...prev, baseAction]);

          part.pts.forEach((pt, idx) => {
            const ptId = window.setTimeout(() => {
              if (!turnActiveRef.current) return;
              setActions((prev) =>
                prev.map((a) =>
                  a.id === strokeId
                    ? { ...a, points: [...a.points, { nx: pt[0], ny: pt[1] }] }
                    : a
                )
              );
            }, idx * 145);
            botTimeoutsRef.current.push(ptId);
          });
        }, stepDelay);
        botTimeoutsRef.current.push(tId);
        stepDelay += Math.max(700, part.pts.length * 165 + 260);
      });

      // Other AI bots guess realistically
      const otherBots = playersRef.current.filter((p) => !p.isHuman && p.id !== drawer.id);
      otherBots.forEach((bot, idx) => {
        const delay = 8000 + idx * 6000 + Math.floor(Math.random() * 4500);
        const gId = window.setTimeout(() => {
          if (!turnActiveRef.current) return;
          setPlayers((prev) => {
            const found = prev.find((p) => p.id === bot.id);
            if (!found || found.guessed) return prev;
            const next = prev.map((p) => {
              if (p.id === bot.id) {
                const newStreak = p.streak + 1;
                return {
                  ...p,
                  guessed: true,
                  streak: newStreak,
                  bestStreak: Math.max(p.bestStreak, newStreak),
                  score: p.score + 110 + timerSecondsRef.current,
                };
              }
              if (p.id === drawer.id) return { ...p, score: p.score + 40 };
              return p;
            });
            playersRef.current = next;
            if (!mutedRef.current.has(bot.id)) {
              addChat(bot.name, 'guessed the word!', 'success');
            }
            sfx.correct(1);
            window.setTimeout(() => checkAllGuessed(next), 60);
            return next;
          });
        }, delay);
        botTimeoutsRef.current.push(gId);
      });
    },
    [addChat, checkAllGuessed]
  );

  const openWordPicker = useCallback(
    (choices: WordEntry[]) => {
      setPickerChoices(choices);
      setPickerSecs(12);
      let left = 12;

      if (pickerIntervalRef.current) clearInterval(pickerIntervalRef.current);
      pickerIntervalRef.current = window.setInterval(() => {
        left -= 1;
        setPickerSecs(Math.max(0, left));
        if (left <= 3 && left > 0) sfx.tick();
        if (left <= 0) {
          if (pickerIntervalRef.current) {
            clearInterval(pickerIntervalRef.current);
            pickerIntervalRef.current = null;
          }
          setPickerChoices(null);
          const pick = choices[Math.floor(Math.random() * choices.length)];
          if (mpModeRef.current === 'client') {
            mpSendToHost({ type: 'WORD_PICKED', wordObj: pick });
          } else {
            addChat('Studio', `Auto-picked "${pick.word}" (${pick.scope})`, 'hint');
            launchActiveTurn(pick);
          }
        }
      }, 1000);
    },
    [addChat, launchActiveTurn, mpSendToHost]
  );

  const beginTurn = useCallback(
    (overridePlayers?: Player[], overrideDrawerIdx?: number, overrideRound?: number) => {
      clearAllTimers();
      setTurnActive(false);
      turnActiveRef.current = false;
      setUserGuessed(false);
      setActions([]);
      actionsRef.current = [];
      setRevealedIndices(new Set());
      revealedRef.current = new Set();
      setScopeHintVisible(false);
      scopeHintRef.current = false;
      setDiscovery(null);

      const basePlayers = (overridePlayers || playersRef.current).map((p) => ({
        ...p,
        guessed: false,
      }));
      playersRef.current = basePlayers;
      setPlayers(basePlayers);

      let dIdx = overrideDrawerIdx ?? drawerIndexRef.current;
      if (dIdx >= basePlayers.length) dIdx = 0;
      drawerIndexRef.current = dIdx;
      setDrawerIndex(dIdx);

      const roundNum = overrideRound ?? currentRoundRef.current;
      currentRoundRef.current = roundNum;
      setCurrentRound(roundNum);

      const drawer = basePlayers[dIdx];
      if (!drawer) return;

      if (mpModeRef.current === 'host') {
        mpBroadcast({
          type: 'TURN_START',
          currentRound: roundNum,
          drawerIndex: dIdx,
          players: basePlayers,
          turnDuration: turnDurationRef.current,
        });
      }

      if (drawer.id === myIdRef.current) {
        guessInputRef.current?.blur();
        if (mpModeRef.current !== 'client') {
          const choices = wordEngine.pickDiverseChoices(3);
          openWordPicker(choices);
        }
      } else if (drawer.isRemoteHuman) {
        setActiveWord(null);
        if (mpModeRef.current === 'host') {
          const choices = wordEngine.pickDiverseChoices(3);
          mpSendTo(drawer.id, { type: 'WORD_CHOICES', choices });
        }
      } else {
        if (mpModeRef.current !== 'client') {
          const pick = wordEngine.pickDiverseChoices(1)[0];
          launchActiveTurn(pick, dIdx);
          animateBotDrawing(pick, drawer);
        }
      }
    },
    [animateBotDrawing, clearAllTimers, launchActiveTurn, mpBroadcast, mpSendTo, openWordPicker]
  );

  const advanceAfterDiscoveryRef = useRef<() => void>(() => {});
  advanceAfterDiscoveryRef.current = () => {
    if (discoveryIntervalRef.current) {
      clearInterval(discoveryIntervalRef.current);
      discoveryIntervalRef.current = null;
    }
    setDiscovery(null);

    let nextDrawer = drawerIndexRef.current + 1;
    let nextRound = currentRoundRef.current;
    if (nextDrawer >= playersRef.current.length) {
      nextDrawer = 0;
      nextRound += 1;
    }
    if (nextRound > totalRoundsRef.current) {
      showFinalPodium();
    } else {
      beginTurn(playersRef.current, nextDrawer, nextRound);
    }
  };

  // Handle bots guessing when the player draws
  const maybeTriggerBotGuesses = useCallback(() => {
    if (!turnActiveRef.current) return;
    const drawer = playersRef.current[drawerIndexRef.current];
    if (!drawer || drawer.id !== myIdRef.current) return;

    const unguessed = playersRef.current.filter((p) => !p.isHuman && !p.guessed);
    if (unguessed.length === 0) return;

    const count = actionsRef.current.length;
    if (count === 2 || count === 4 || count === 6) {
      const bot = unguessed[0];
      const tId = window.setTimeout(() => {
        if (!turnActiveRef.current) return;
        const word = activeWordRef.current;
        if (!word) return;
        setPlayers((prev) => {
          const found = prev.find((p) => p.id === bot.id);
          if (!found || found.guessed) return prev;
          const next = prev.map((p) => {
            if (p.id === bot.id) {
              return { ...p, guessed: true, score: p.score + 95 + timerSecondsRef.current };
            }
            if (p.id === myIdRef.current) {
              return { ...p, score: p.score + 65 };
            }
            return p;
          });
          playersRef.current = next;
          if (!mutedRef.current.has(bot.id)) {
            addChat(bot.name, `guessed "${word.word}"! (+65 artist pts)`, 'success');
          }
          sfx.correct(1);
          addXp(15);
          spawnReaction(`${bot.name} loved your sketch!`);
          window.setTimeout(() => checkAllGuessed(next), 60);
          return next;
        });
      }, 900 + Math.random() * 900);
      botTimeoutsRef.current.push(tId);
    }
  }, [addChat, addXp, checkAllGuessed, spawnReaction]);

  // ---- Guess Processing ----
  const processGuessOnHost = useCallback(
    (guesserId: string, raw: string) => {
      const clean = raw.trim();
      const wordObj = activeWordRef.current;
      const list = playersRef.current;
      const drawer = list[drawerIndexRef.current];
      const guesser = list.find((p) => p.id === guesserId);
      if (!clean || !turnActiveRef.current || !wordObj || !guesser || guesser.guessed || drawer?.id === guesserId) {
        return;
      }

      if (containsProfanity(clean)) {
        if (guesserId === myIdRef.current) {
          addChat('Safe Chat', 'Message filtered to keep the studio friendly.', 'warn');
          sfx.warn();
        } else {
          mpSendTo(guesserId, {
            type: 'CHAT_MSG',
            sender: 'Safe Chat',
            text: 'Message filtered to keep the studio friendly.',
            tone: 'warn',
          });
        }
        return;
      }

      const lower = clean.toLowerCase();
      const candidates = [wordObj.word.toLowerCase(), ...wordObj.aliases.map((a) => a.toLowerCase())];

      for (const c of candidates) {
        const dist = levenshtein(lower, c);
        if (lower === c || (dist === 1 && c.length >= 5)) {
          const newStreak = (guesser.streak || 0) + 1;
          const streakBonus = newStreak >= 2 ? (newStreak - 1) * 40 : 0;
          const diffBonus = DIFFICULTY_BONUS[wordObj.difficulty] || 0;
          const speedBonus = timerSecondsRef.current * 2;
          const pts = 110 + speedBonus + streakBonus + diffBonus;

          const next = list.map((p) => {
            if (p.id === guesserId) {
              return {
                ...p,
                guessed: true,
                streak: newStreak,
                bestStreak: Math.max(p.bestStreak || 0, newStreak),
                score: p.score + pts,
              };
            }
            if (drawer && p.id === drawer.id) {
              return { ...p, score: p.score + 50 };
            }
            return p;
          });
          playersRef.current = next;
          setPlayers(next);

          if (guesserId === myIdRef.current) {
            setUserGuessed(true);
            setBurstKey((k) => k + 1);
            spawnScorePop(
              newStreak >= 2 ? `+${pts} pts · ${newStreak}x Streak!` : `+${pts} pts!`
            );
            addXp(20 + (newStreak >= 2 ? 10 : 0));
          }

          const msg = `${dist === 1 ? 'Typo forgiven! ' : ''}guessed it! (+${pts} pts${
            newStreak >= 2 ? ` · ${newStreak}x` : ''
          })`;
          addChat(guesser.name, msg, 'success');
          sfx.correct(newStreak);

          if (mpModeRef.current === 'host') {
            mpBroadcast({ type: 'CHAT_MSG', sender: guesser.name, text: msg, tone: 'success' });
            mpBroadcast({ type: 'PLAYER_GUESSED', playerId: guesserId, players: next });
          }

          checkAllGuessed(next);
          return;
        }

        if (dist === 2 && c.length >= 5) {
          if (guesserId === myIdRef.current) {
            addChat(guesser.name, `"${clean}" — super close!`, 'hint');
            sfx.close();
          } else {
            mpSendTo(guesserId, {
              type: 'CHAT_MSG',
              sender: guesser.name,
              text: `"${clean}" — super close!`,
              tone: 'hint',
            });
          }
          return;
        }
      }

      addChat(guesser.name, clean, 'normal');
      sfx.tap();
      if (mpModeRef.current === 'host') {
        mpBroadcast({ type: 'CHAT_MSG', sender: guesser.name, text: clean, tone: 'normal' });
      }
    },
    [addChat, addXp, checkAllGuessed, mpBroadcast, mpSendTo, spawnScorePop]
  );

  // ---- Kick & Leave Helpers ----
  const removePlayer = useCallback(
    (targetId: string) => {
      const idx = playersRef.current.findIndex((p) => p.id === targetId);
      if (idx === -1) return;
      const wasDrawer = idx === drawerIndexRef.current;
      const next = playersRef.current.filter((p) => p.id !== targetId);
      let nextDrawer = drawerIndexRef.current;
      if (idx < nextDrawer) nextDrawer -= 1;
      if (nextDrawer >= next.length) nextDrawer = 0;

      playersRef.current = next;
      drawerIndexRef.current = nextDrawer;
      setPlayers(next);
      setDrawerIndex(nextDrawer);
      sfx.leave();

      if (mpModeRef.current === 'host') {
        mpBroadcast({ type: 'PLAYER_REMOVED', players: next, drawerIndex: nextDrawer });
      }

      if (next.length < 2) {
        addChat('Studio', 'Not enough players left — wrapping up match!', 'system');
        showFinalPodium(next);
        return;
      }

      if (wasDrawer) {
        if (turnActiveRef.current) {
          finishTurn('Drawer left the room', undefined, next);
        } else if (mpModeRef.current !== 'client') {
          setPickerChoices(null);
          beginTurn(next, nextDrawer);
        }
      } else {
        checkAllGuessed(next);
      }
    },
    [addChat, beginTurn, checkAllGuessed, finishTurn, mpBroadcast, showFinalPodium]
  );

  const processKickVote = useCallback(
    (voterId: string, targetId: string) => {
      const list = playersRef.current;
      const voter = list.find((p) => p.id === voterId);
      const target = list.find((p) => p.id === targetId);
      if (!voter || !target || voterId === targetId) return;

      const existing = new Set(kickVotesRef.current[targetId] || []);
      existing.add(voterId);
      const nextVotes = { ...kickVotesRef.current, [targetId]: Array.from(existing) };
      kickVotesRef.current = nextVotes;
      setKickVotes(nextVotes);

      const needed = Math.max(2, Math.ceil(list.length / 2));
      const msg = `${voter.name} voted to kick ${target.name} (${existing.size}/${needed}).`;
      sfx.warn();
      addChat('Safety', msg, 'warn');
      if (mpModeRef.current === 'host') {
        mpBroadcast({ type: 'CHAT_MSG', sender: 'Safety', text: msg, tone: 'warn' });
      }

      if (existing.size >= needed) {
        const kickMsg = `Majority reached. ${target.name} was removed.`;
        addChat('Safety', kickMsg, 'warn');
        if (mpModeRef.current === 'host') {
          mpBroadcast({ type: 'CHAT_MSG', sender: 'Safety', text: kickMsg, tone: 'warn' });
          mpSendTo(targetId, { type: 'KICKED' });
          clientConnsRef.current.delete(targetId);
        }
        removePlayer(targetId);
      }
    },
    [addChat, mpBroadcast, mpSendTo, removePlayer]
  );

  // ---- Start Solo Warm-Up Match ----
  const startSoloMatch = useCallback(
    (opts?: { name?: string; rounds?: number; duration?: number; customWords?: string[] }) => {
      clearAllTimers();
      mpCleanup();
      const name = opts?.name || ROOM_VIBES[Math.floor(Math.random() * ROOM_VIBES.length)];
      const rounds = opts?.rounds || 3;
      const duration = opts?.duration || 75;
      const custom = opts?.customWords || [];

      lastMatchOptsRef.current = { name, rounds, duration, customWords: custom, isSolo: true };
      wordEngine.configure({ scopeMode: selectedScopes, customWords: custom });
      wordEngine.resetMatchUsed();

      const meId = sbUserIdRef.current || 'you';
      myIdRef.current = meId;
      setMyId(meId);
      setRoomName(name);
      roomNameRef.current = name;
      setTotalRounds(rounds);
      totalRoundsRef.current = rounds;
      setTurnDuration(duration);
      turnDurationRef.current = duration;

      const otherSigils = SIGILS.filter((s) => s.id !== selectedSigil.id);
      const roster: Player[] = [
        {
          id: meId,
          name: playerName.trim() || 'Player',
          level: userLevel,
          score: 0,
          streak: 0,
          bestStreak: 0,
          karma: 100,
          sigil: selectedSigil,
          isHuman: true,
          guessed: false,
        },
        ...BOT_NAMES.slice(0, 3).map((bName, i) => ({
          id: `bot_${i + 1}`,
          name: bName,
          level: Math.max(1, userLevel + (i % 2 === 0 ? 1 : -1)),
          score: 0,
          streak: 0,
          bestStreak: 0,
          karma: 96 + i,
          sigil: otherSigils[i % otherSigils.length],
          isHuman: false,
          guessed: false,
        })),
      ];

      setPlayers(roster);
      playersRef.current = roster;
      setSnapshots([]);
      setChat([]);
      setKickVotes({});
      kickVotesRef.current = {};
      setMutedIds(new Set());
      setShowPodium(false);
      setShowMatchmaking(false);
      setShowCreateRoom(false);
      setShowRoomLobby(false);
      setScreen('game');
      sfx.join();
      addChat('Studio', `Entered ${name} · ${rounds} rounds from random categories!`, 'system');
      window.setTimeout(() => beginTurn(roster, 0, 1), 80);
    },
    [beginTurn, clearAllTimers, mpCleanup, playerName, selectedScopes, selectedSigil, userLevel, addChat]
  );

  // ---- Supabase Realtime Connection ----
  const syncPresenceRoster = useCallback(() => {
    const ch = channelRef.current;
    if (!ch) return;
    const state = ch.presenceState() as Record<string, Array<{
      id?: string;
      name?: string;
      sigilId?: string;
      level?: number;
      isHost?: boolean;
      joinedAt?: number;
    }>>;

    const present: ConnectedPeer[] = [];
    Object.keys(state).forEach((key) => {
      const metas = state[key];
      if (metas && metas.length) {
        const m = metas[metas.length - 1];
        present.push({
          id: m.id || key,
          name: m.name || 'Player',
          sigil: SIGILS.find((s) => s.id === m.sigilId) || getSigilForName(m.name || 'Player'),
          level: Number(m.level) || 1,
          isHost: Boolean(m.isHost),
        });
      }
    });
    present.sort((a, b) => (a.isHost ? -1 : b.isHost ? 1 : a.name.localeCompare(b.name)));

    const host = present.find((p) => p.isHost) || present[0];
    if (host) {
      hostIdRef.current = host.id;
      host.isHost = true;
      const amHost = host.id === myIdRef.current;
      setMpMode(amHost ? 'host' : 'client');
      mpModeRef.current = amHost ? 'host' : 'client';
    }

    clientConnsRef.current.clear();
    for (const p of present) {
      if (p.id !== myIdRef.current) {
        clientConnsRef.current.set(p.id, {
          id: p.id,
          name: p.name,
          level: p.level,
          score: 0,
          streak: 0,
          bestStreak: 0,
          karma: 100,
          sigil: p.sigil,
          isHuman: true,
          isRemoteHuman: true,
          guessed: false,
        });
      }
    }
    connectedPeersRef.current = present;
    setConnectedPeers(present);
  }, []);

  const handleBroadcastEvent = useCallback(
    (payload: Record<string, unknown>) => {
      const type = payload?.type as string | undefined;
      if (!type) return;
      if (payload._from === myIdRef.current) return;
      if (
        payload._to &&
        payload._to !== myIdRef.current &&
        !(payload._to === 'HOST' && mpModeRef.current === 'host')
      ) {
        return;
      }

      // Live drawing sync
      if (type === 'STROKE_START') {
        const stroke = payload.stroke as StrokeAction;
        setActions((prev) => {
          const next = [...prev, stroke];
          actionsRef.current = next;
          return next;
        });
        return;
      }
      if (type === 'STROKE_POINT') {
        const pt = payload.pt as DrawPoint;
        setActions((prev) => {
          if (!prev.length) return prev;
          const next = prev.slice();
          const last = next[next.length - 1];
          next[next.length - 1] = { ...last, points: [...last.points, pt] };
          actionsRef.current = next;
          return next;
        });
        return;
      }
      if (type === 'STROKE_SYNC') {
        const stroke = payload.stroke as StrokeAction;
        setActions((prev) => {
          const next = prev.length ? [...prev.slice(0, -1), stroke] : [stroke];
          actionsRef.current = next;
          return next;
        });
        return;
      }
      if (type === 'FLOOD_FILL') {
        const action = payload.action as StrokeAction;
        setActions((prev) => {
          const next = [...prev, action];
          actionsRef.current = next;
          return next;
        });
        sfx.fill();
        return;
      }
      if (type === 'STROKE_UNDO') {
        setActions((prev) => {
          const next = prev.slice(0, -1);
          actionsRef.current = next;
          return next;
        });
        return;
      }
      if (type === 'STROKE_CLEAR') {
        setActions([]);
        actionsRef.current = [];
        return;
      }
      if (type === 'REACTION') {
        sfx.reaction();
        spawnReaction(`${payload.senderName} sent ${payload.reaction}`);
        return;
      }
      if (type === 'FRIEND_REQ') {
        void loadCloudFriends();
        toast(`${payload.fromName} sent a friend request!`);
        return;
      }
      if (type === 'FRIEND_ACCEPT') {
        void loadCloudFriends();
        toast(`${payload.fromName} accepted your friend request!`);
        return;
      }

      // Host-only
      if (mpModeRef.current === 'host') {
        if (
          type === 'WORD_PICKED' &&
          playersRef.current[drawerIndexRef.current]?.id === payload._from
        ) {
          launchActiveTurn(payload.wordObj as WordEntry);
        } else if (type === 'GUESS_SUBMIT') {
          processGuessOnHost(String(payload._from), String(payload.text || ''));
        } else if (type === 'STUMPED_REVEAL') {
          const p = playersRef.current.find((x) => x.id === payload._from);
          const msg = 'revealed the word to learn!';
          addChat(p?.name || 'Player', msg, 'hint');
          mpBroadcast({ type: 'CHAT_MSG', sender: p?.name || 'Player', text: msg, tone: 'hint' });
          finishTurn('Revealed to learn');
        } else if (type === 'KICK_VOTE') {
          processKickVote(String(payload._from), String(payload.targetId));
        }
        return;
      }

      // Client-only
      if (type === 'MATCH_START') {
        clearAllTimers();
        setShowRoomLobby(false);
        setShowMatchmaking(false);
        setShowCreateRoom(false);
        setShowPodium(false);
        setScreen('game');
        setRoomName(String(payload.roomName || 'Live Room'));
        setTotalRounds(Number(payload.rounds || 3));
        setTurnDuration(Number(payload.turnDuration || 75));
        const list = (payload.players as Player[]).map((p) => ({
          ...p,
          isRemoteHuman: p.id !== myIdRef.current,
        }));
        setPlayers(list);
        playersRef.current = list;
        setSnapshots([]);
        setChat([]);
        wordEngine.resetMatchUsed();
        sfx.join();
        addChat('Studio', `Joined live match in ${payload.roomName}!`, 'system');
      } else if (type === 'TURN_START') {
        clearAllTimers();
        setTurnActive(false);
        turnActiveRef.current = false;
        setUserGuessed(false);
        setActions([]);
        actionsRef.current = [];
        setRevealedIndices(new Set());
        revealedRef.current = new Set();
        setScopeHintVisible(false);
        setDiscovery(null);
        setCurrentRound(Number(payload.currentRound));
        setDrawerIndex(Number(payload.drawerIndex));
        const list = (payload.players as Player[]).map((p) => ({
          ...p,
          isRemoteHuman: p.id !== myIdRef.current,
        }));
        setPlayers(list);
        playersRef.current = list;
        setActiveWord(null);
      } else if (type === 'WORD_CHOICES') {
        openWordPicker(payload.choices as WordEntry[]);
      } else if (type === 'TURN_ACTIVE') {
        if (Array.isArray(payload.usedWords)) {
          wordEngine.syncUsedWords(payload.usedWords as string[]);
        }
        launchActiveTurn(
          payload.wordObj as WordEntry,
          Number(payload.drawerIndex),
          Number(payload.turnDuration)
        );
      } else if (type === 'TIMER_SYNC') {
        setTimerSeconds(Number(payload.timerSeconds));
        timerSecondsRef.current = Number(payload.timerSeconds);
        if (Array.isArray(payload.revealed)) {
          const next = new Set(payload.revealed as number[]);
          setRevealedIndices(next);
          revealedRef.current = next;
        }
        if (payload.scopeHint) setScopeHintVisible(true);
      } else if (type === 'CHAT_MSG') {
        const tone = (payload.tone as ChatTone) || 'normal';
        addChat(String(payload.sender), String(payload.text), tone);
        if (tone === 'success') sfx.correct(1);
        else if (tone === 'hint') sfx.close();
        else if (tone === 'warn') sfx.warn();
        else sfx.tap();
      } else if (type === 'PLAYER_GUESSED') {
        const list = (payload.players as Player[]).map((p) => ({
          ...p,
          isRemoteHuman: p.id !== myIdRef.current,
        }));
        setPlayers(list);
        playersRef.current = list;
        if (payload.playerId === myIdRef.current) {
          setUserGuessed(true);
          setBurstKey((k) => k + 1);
          addXp(20);
        }
      } else if (type === 'TURN_END') {
        if (Array.isArray(payload.usedWords)) {
          wordEngine.syncUsedWords(payload.usedWords as string[]);
        }
        const list = (payload.players as Player[]).map((p) => ({
          ...p,
          isRemoteHuman: p.id !== myIdRef.current,
        }));
        setPlayers(list);
        playersRef.current = list;
        finishTurn(String(payload.reason), payload.wordObj as WordEntry, list);
      } else if (type === 'PODIUM') {
        const list = (payload.players as Player[]).map((p) => ({
          ...p,
          isRemoteHuman: p.id !== myIdRef.current,
        }));
        setRoomName(String(payload.roomName));
        setTotalRounds(Number(payload.totalRounds));
        showFinalPodium(list);
      } else if (type === 'PLAYER_REMOVED') {
        const list = (payload.players as Player[]).map((p) => ({
          ...p,
          isRemoteHuman: p.id !== myIdRef.current,
        }));
        setPlayers(list);
        playersRef.current = list;
        setDrawerIndex(Number(payload.drawerIndex));
      } else if (type === 'KICKED') {
        clearAllTimers();
        mpCleanup();
        setScreen('lobby');
        toast('You were removed from the room.');
      }
    },
    [
      addChat,
      addXp,
      clearAllTimers,
      finishTurn,
      launchActiveTurn,
      loadCloudFriends,
      mpBroadcast,
      mpCleanup,
      openWordPicker,
      processGuessOnHost,
      processKickVote,
      showFinalPodium,
      spawnReaction,
      toast,
    ]
  );

  const connectRoomChannel = useCallback(
    async (code: string, isHostRole: boolean) => {
      mpCleanup();
      if (!sb) {
        setRoomStatusText('Offline Mode');
        setRoomStatusTone('err');
        return;
      }

      const id = sbUserIdRef.current || 'guest_' + Math.random().toString(36).slice(2, 8);
      myIdRef.current = id;
      setMyId(id);
      roomCodeRef.current = code;
      setRoomCode(code);
      setMpMode(isHostRole ? 'host' : 'client');
      mpModeRef.current = isHostRole ? 'host' : 'client';
      if (isHostRole) hostIdRef.current = id;
      setRoomStatusText('Connecting...');
      setRoomStatusTone('wait');

      const ch = sb.channel('looma-room:' + code.toUpperCase(), {
        config: {
          presence: { key: id },
          broadcast: { self: false },
        },
      });

      ch.on('presence', { event: 'sync' }, () => syncPresenceRoster())
        .on('presence', { event: 'join' }, ({ key }) => {
          if (key !== id) sfx.join();
        })
        .on('presence', { event: 'leave' }, ({ key }) => {
          if (key !== id && mpModeRef.current === 'host' && screenRef.current === 'game') {
            removePlayer(key);
          }
        })
        .on('broadcast', { event: 'game' }, ({ payload }) =>
          handleBroadcastEvent(payload as Record<string, unknown>)
        );

      channelRef.current = ch;

      ch.subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          setRoomStatusText('Live Cloud Room');
          setRoomStatusTone('live');
          await ch.track({
            id,
            name: playerName.trim() || 'Player',
            sigilId: selectedSigil.id,
            level: userLevel,
            isHost: isHostRole,
            joinedAt: Date.now(),
          });
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setRoomStatusText('Reconnecting...');
          setRoomStatusTone('err');
        }
      });
    },
    [handleBroadcastEvent, mpCleanup, playerName, removePlayer, selectedSigil.id, syncPresenceRoster, userLevel]
  );

  const launchHostMultiplayerMatch = useCallback(async () => {
    const me: Player = {
      id: myIdRef.current,
      name: playerName.trim() || 'Player',
      level: userLevel,
      score: 0,
      streak: 0,
      bestStreak: 0,
      karma: 100,
      sigil: selectedSigil,
      isHuman: true,
      guessed: false,
    };
    const remotes = Array.from(clientConnsRef.current.values());
    const all = [me, ...remotes];
    if (all.length < 2) {
      toast('Wait for at least 1 more player to join!');
      return;
    }

    if (sb) {
      try {
        await sb.from('rooms').update({ status: 'playing' }).eq('code', roomCodeRef.current);
      } catch {
        // Ignore
      }
    }

    clearAllTimers();
    wordEngine.configure({ scopeMode: selectedScopes, customWords: customWordsRef.current });
    wordEngine.resetMatchUsed();

    setPlayers(all);
    playersRef.current = all;
    setSnapshots([]);
    setChat([]);
    setShowRoomLobby(false);
    setShowMatchmaking(false);
    setShowPodium(false);
    setScreen('game');
    sfx.join();

    mpBroadcast({
      type: 'MATCH_START',
      roomName: roomNameRef.current,
      rounds: totalRoundsRef.current,
      turnDuration: turnDurationRef.current,
      players: all,
    });

    addChat('Studio', `Live match started (${all.length} players)!`, 'system');
    window.setTimeout(() => beginTurn(all, 0, 1), 120);
  }, [addChat, beginTurn, clearAllTimers, mpBroadcast, playerName, selectedScopes, selectedSigil, toast, userLevel]);

  const openPrivateRoom = useCallback(
    async (opts: {
      code?: string;
      name: string;
      rounds: number;
      duration: number;
      customWords: string[];
      asClient: boolean;
    }) => {
      const code =
        opts.code || 'LOOMA-' + Math.random().toString(36).slice(2, 6).toUpperCase();
      setRoomCode(code);
      roomCodeRef.current = code;
      setRoomName(opts.name);
      roomNameRef.current = opts.name;
      setTotalRounds(opts.rounds);
      totalRoundsRef.current = opts.rounds;
      setTurnDuration(opts.duration);
      turnDurationRef.current = opts.duration;
      customWordsRef.current = opts.customWords;
      setShowCreateRoom(false);
      setShowRoomLobby(true);

      const uid = sbUserIdRef.current;
      if (sb && uid) {
        try {
          if (opts.asClient) {
            const { data } = await sb.from('rooms').select('*').eq('code', code).maybeSingle();
            if (data) {
              setRoomName(data.name || 'Private Room');
              roomNameRef.current = data.name || 'Private Room';
              setTotalRounds(data.rounds || 3);
              totalRoundsRef.current = data.rounds || 3;
              setTurnDuration(data.turn_duration || 75);
              turnDurationRef.current = data.turn_duration || 75;
            }
          } else {
            await sb.from('rooms').upsert(
              {
                code,
                name: opts.name,
                host_id: uid,
                topic_vibe: 'all',
                is_public: false,
                max_players: 10,
                rounds: opts.rounds,
                turn_duration: opts.duration,
                status: 'waiting',
              },
              { onConflict: 'code' }
            );
          }
          await sb
            .from('room_players')
            .upsert({ room_code: code, user_id: uid, score: 0 }, { onConflict: 'room_code,user_id' });
        } catch {
          // Ignore
        }
      }

      await connectRoomChannel(code, !opts.asClient);
    },
    [connectRoomChannel]
  );

  const startQuickMatch = useCallback(async () => {
    clearAllTimers();
    mmNoAiRef.current = false;
    setMmShowAiOption(false);
    setShowMatchmaking(true);
    setRoomName(ROOM_VIBES[Math.floor(Math.random() * ROOM_VIBES.length)]);
    setTotalRounds(3);
    setTurnDuration(75);
    sfx.select();

    let targetCode: string | null = null;
    let hosting = true;
    const uid = sbUserIdRef.current;

    if (sb && uid) {
      try {
        const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
        const { data: openRooms } = await sb
          .from('rooms')
          .select('code, name')
          .eq('is_public', true)
          .eq('status', 'waiting')
          .gte('created_at', cutoff)
          .order('created_at', { ascending: true })
          .limit(5);

        if (openRooms?.length) {
          for (const r of openRooms) {
            const { count } = await sb
              .from('room_players')
              .select('*', { count: 'exact', head: true })
              .eq('room_code', r.code);
            if ((count || 0) < 10) {
              targetCode = r.code;
              hosting = false;
              break;
            }
          }
        }

        if (!targetCode) {
          targetCode = 'PUB-' + Math.random().toString(36).slice(2, 6).toUpperCase();
          hosting = true;
          await sb.from('rooms').insert({
            code: targetCode,
            name: roomNameRef.current,
            host_id: uid,
            topic_vibe: 'all',
            is_public: true,
            max_players: 10,
            rounds: 3,
            turn_duration: 75,
            status: 'waiting',
          });
        }
        await sb
          .from('room_players')
          .upsert({ room_code: targetCode, user_id: uid, score: 0 }, { onConflict: 'room_code,user_id' });
      } catch {
        // Ignore
      }
    }

    await connectRoomChannel(targetCode || 'PUB-LOOMA', hosting);

    mmTimeoutRef.current = window.setTimeout(() => {
      if (showMatchmakingRef.current && connectedPeersRef.current.length < 2) {
        setMmShowAiOption(true);
      }
    }, 5000);
  }, [clearAllTimers, connectRoomChannel]);

  // Boot Supabase + check ?room= URL param for instant viral invite joining!
  useEffect(() => {
    void initSupabase().then(() => {
      try {
        const params = new URLSearchParams(window.location.search);
        const urlRoom = params.get('room');
        if (urlRoom && urlRoom.trim()) {
          void openPrivateRoom({
            code: extractRoomCode(urlRoom),
            name: 'Joining Room...',
            rounds: 3,
            duration: 75,
            customWords: [],
            asClient: true,
          });
        }
      } catch {
        // Ignore
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keyboard shortcuts during active gameplay + Enter to start on Lobby
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if (screenRef.current === 'lobby') {
        if (e.key === 'Enter' && !inInput && !showCreateRoom && !showFriends && !showAccount && !showRoomLobby && !showMatchmaking) {
          startSoloMatch();
        }
        return;
      }

      if (e.key === 'Escape') {
        setShowFriends(false);
        setShowAccount(false);
        setActionPlayer(null);
        setShowLeaveConfirm(false);
        return;
      }

      const amDrawer =
        playersRef.current[drawerIndexRef.current]?.id === myIdRef.current && turnActiveRef.current;
      if (!amDrawer || inInput) return;

      const lower = e.key.toLowerCase();
      if (lower === 'b') {
        setActiveTool('pen');
        sfx.tap();
      } else if (lower === 'h') {
        setActiveTool('highlighter');
        sfx.tap();
      } else if (lower === 'e') {
        setActiveTool('eraser');
        sfx.tap();
      } else if (lower === 'f') {
        setActiveTool('fill');
        sfx.tap();
      } else if ((lower === 'z' && (e.ctrlKey || e.metaKey)) || lower === 'z') {
        setActions((prev) => {
          if (!prev.length) return prev;
          const next = prev.slice(0, -1);
          actionsRef.current = next;
          mpBroadcast({ type: 'STROKE_UNDO' });
          sfx.tap();
          return next;
        });
      } else if (/^[1-8]$/.test(e.key)) {
        const idx = parseInt(e.key, 10) - 1;
        if (SWATCHES[idx]) {
          setActiveColor(SWATCHES[idx]);
          setActiveTool((t) => (t === 'eraser' ? 'pen' : t));
          sfx.tap();
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mpBroadcast, showAccount, showCreateRoom, showFriends, showMatchmaking, showRoomLobby, startSoloMatch]);

  // Derived values for HUD
  const isMyTurn = useMemo(
    () => players[drawerIndex]?.id === myId,
    [players, drawerIndex, myId]
  );

  const rankedPlayers = useMemo(() => {
    return players
      .map((p, idx) => ({ p, idx }))
      .sort((a, b) => b.p.score - a.p.score || a.idx - b.idx);
  }, [players]);

  const wordDisplay = useMemo(() => {
    if (!activeWord) return '• • •';
    return maskWordDisplay(activeWord.word, revealedIndices, isMyTurn || userGuessed);
  }, [activeWord, isMyTurn, revealedIndices, userGuessed]);

  const wordLenLabel = useMemo(() => {
    if (!activeWord) return '';
    return formatWordLength(activeWord.word);
  }, [activeWord]);

  const showStumped = useMemo(() => {
    if (!turnActive || isMyTurn || userGuessed || timerSeconds <= 10) return false;
    const others = players.filter((p, idx) => idx !== drawerIndex && p.id !== myId);
    return others.length > 0 && others.every((p) => p.guessed);
  }, [drawerIndex, isMyTurn, myId, players, timerSeconds, turnActive, userGuessed]);

  const me = players.find((p) => p.id === myId);

  // Social handlers
  const handleSearchFriends = useCallback(async (q: string) => {
    if (!sb || !sbUserIdRef.current) return [];
    const { data } = await sb
      .from('profiles')
      .select('id, username, sigil_id, level')
      .ilike('username', `%${sanitizeHandle(q)}%`)
      .neq('id', sbUserIdRef.current)
      .order('level', { ascending: false })
      .limit(8);
    return (data || []).map((row) => ({
      id: row.id,
      username: row.username,
      sigil: SIGILS.find((s) => s.id === row.sigil_id) || getSigilForName(row.username),
      level: row.level || 1,
    }));
  }, []);

  const handleSendFriendRequest = useCallback(
    async (username: string, targetId?: string) => {
      const uid = sbUserIdRef.current;
      if (!sb || !uid) {
        toast('Cloud sync required for friend requests.');
        return;
      }
      try {
        let tid = targetId;
        if (!tid) {
          const { data } = await sb
            .from('profiles')
            .select('id')
            .ilike('username', username)
            .neq('id', uid)
            .limit(1);
          tid = data?.[0]?.id;
        }
        if (!tid) {
          toast(`Player "${username}" not found.`);
          return;
        }
        await sb
          .from('friendships')
          .upsert({ requester_id: uid, addressee_id: tid, status: 'pending' }, { onConflict: 'requester_id,addressee_id' });
        setSentReqs((prev) => (prev.includes(username) ? prev : [username, ...prev]));
        mpBroadcast({ type: 'FRIEND_REQ', fromName: playerName });
        sfx.select();
        toast(`Friend request sent to @${username}`);
        void loadCloudFriends();
      } catch {
        toast('Could not send request right now.');
      }
    },
    [loadCloudFriends, mpBroadcast, playerName, toast]
  );

  const handleAcceptFriend = useCallback(
    async (name: string) => {
      const row = cloudFriendRows.find((r) => r.name === name && r.status === 'pending' && r.isIncoming);
      if (sb && row) {
        await sb.from('friendships').update({ status: 'accepted' }).eq('id', row.id);
      }
      setIncomingReqs((prev) => prev.filter((x) => x !== name));
      setFriends((prev) => (prev.includes(name) ? prev : [name, ...prev]));
      mpBroadcast({ type: 'FRIEND_ACCEPT', fromName: playerName });
      sfx.join();
      toast(`${name} added to your friends!`);
    },
    [cloudFriendRows, mpBroadcast, playerName, toast]
  );

  const handleDeclineFriend = useCallback(
    async (name: string) => {
      const row = cloudFriendRows.find((r) => r.name === name && r.status === 'pending' && r.isIncoming);
      if (sb && row) {
        await sb.from('friendships').delete().eq('id', row.id);
      }
      setIncomingReqs((prev) => prev.filter((x) => x !== name));
      sfx.tap();
    },
    [cloudFriendRows]
  );

  const handleRemoveFriend = useCallback(
    async (name: string) => {
      const row = cloudFriendRows.find((r) => r.name === name && r.status === 'accepted');
      if (sb && row) {
        await sb.from('friendships').delete().eq('id', row.id);
      }
      setFriends((prev) => prev.filter((x) => x !== name));
      setSquadMembers((prev) => prev.filter((x) => x !== name));
      sfx.leave();
    },
    [cloudFriendRows]
  );

  const handleLeaveToLobby = useCallback(() => {
    clearAllTimers();
    mpCleanup();
    setShowLeaveConfirm(false);
    setShowPodium(false);
    setDiscovery(null);
    setPickerChoices(null);
    setActionPlayer(null);
    setScreen('lobby');
    sfx.leave();
  }, [clearAllTimers, mpCleanup]);

  return (
    <div className="min-h-[100dvh]">
      {screen === 'lobby' ? (
        <LobbyScreen
          playerName={playerName}
          onPlayerNameChange={(val) => {
            setPlayerName(val);
            if (saveHandleTimerRef.current) clearTimeout(saveHandleTimerRef.current);
            saveHandleTimerRef.current = window.setTimeout(() => {
              void syncProfileToCloud(val);
            }, 450);
          }}
          handleStatus={handleStatus}
          handleStatusText={handleStatusText}
          suggestedHandle={suggestedHandle}
          onUseSuggestedHandle={() => {
            if (!suggestedHandle) return;
            setPlayerName(suggestedHandle);
            sfx.select();
            void syncProfileToCloud(suggestedHandle);
          }}
          selectedSigil={selectedSigil}
          onSelectSigil={(sig) => {
            setSelectedSigil(sig);
            sfx.select();
            void syncProfileToCloud(playerName, sig.id);
          }}
          userLevel={userLevel}
          cloudConnected={cloudConnected}
          isDark={isDark}
          onToggleTheme={toggleTheme}
          audioEnabled={audioEnabled}
          onToggleSound={toggleSound}
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
          friendsCount={friends.length}
          incomingCount={incomingReqs.length}
          onOpenFriends={() => {
            void loadCloudFriends();
            setShowFriends(true);
            sfx.select();
          }}
          onOpenAccount={() => {
            setShowAccount(true);
            sfx.select();
          }}
          squadMembers={squadMembers}
          onRemoveSquadMember={(name) => {
            setSquadMembers((prev) => prev.filter((x) => x !== name));
            sfx.leave();
          }}
          onInviteFriendsToSquad={() => {
            void loadCloudFriends();
            setShowFriends(true);
            sfx.select();
          }}
          selectedScopes={selectedScopes}
          onChangeScopes={(next) => {
            setSelectedScopes(next);
            wordEngine.configure({ scopeMode: next });
            sfx.tap();
          }}
          onResetSeenWords={() => {
            wordEngine.resetAllSeen();
            toast('Word history reset!');
            sfx.select();
          }}
          career={career}
          onStartQuickMatch={() => void startQuickMatch()}
          onStartSoloWarmup={() => startSoloMatch()}
          onStartFriendsLobby={() => {
            void openPrivateRoom({
              name: `${playerName.trim() || 'Friends'}'s Squad`,
              rounds: 3,
              duration: 75,
              customWords: [],
              asClient: false,
            });
          }}
          onOpenCreateRoom={() => {
            setShowCreateRoom(true);
            sfx.select();
          }}
          onJoinByCode={(raw) => {
            if (!raw.trim()) {
              toast('Paste a room link or code first');
              return;
            }
            const code = extractRoomCode(raw);
            if (!code) {
              toast('Invalid room code');
              return;
            }
            void openPrivateRoom({
              code,
              name: 'Joining Room...',
              rounds: 3,
              duration: 75,
              customWords: [],
              asClient: true,
            });
          }}
        />
      ) : (
        /* ==================== ACTIVE GAME SHELL ==================== */
        <section
          className={`fixed inset-0 flex flex-col overflow-hidden ${
            keyboardCompact ? 'keyboard-compact' : ''
          }`}
        >
          {/* Compact Top HUD */}
          <header className="hide-on-kb shrink-0 px-2.5 sm:px-5 pt-2 pb-1">
            <div className="max-w-7xl mx-auto studio-panel rounded-2xl px-3 py-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <LoomaLogo size={28} />

                <div className="relative w-9 h-9 flex items-center justify-center shrink-0">
                  <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                    <circle
                      cx="18"
                      cy="18"
                      r="15"
                      fill="none"
                      stroke="var(--ring-track)"
                      strokeWidth="3"
                    />
                    <circle
                      cx="18"
                      cy="18"
                      r="15"
                      fill="none"
                      stroke={timerSeconds <= 12 ? '#e11d48' : '#3b82f6'}
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeDasharray="94.25"
                      strokeDashoffset={94.25 * (1 - timerSeconds / Math.max(1, turnDuration))}
                      className="transition-all duration-300"
                    />
                  </svg>
                  <span
                    className={`absolute font-mono-num text-[11px] font-bold ${
                      timerSeconds <= 12 ? 'text-rose-500' : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {timerSeconds}
                  </span>
                </div>

                <div className="leading-tight min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] font-medium whitespace-nowrap">
                    <span className="text-blue-500 font-semibold font-mono-num">
                      Round {currentRound}/{totalRounds}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate hidden sm:inline">{roomName}</span>
                    {scopeHintVisible && activeWord && !isMyTurn && (
                      <>
                        <span aria-hidden="true" className="hidden sm:inline">
                          ·
                        </span>
                        <span className="text-amber-500 font-semibold truncate">
                          {activeWord.scope}
                        </span>
                      </>
                    )}
                    {isMyTurn && activeWord && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{activeWord.scope}</span>
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-display text-sm sm:text-base font-extrabold tracking-wider text-[var(--text-primary)] whitespace-pre truncate">
                      {wordDisplay}
                    </span>
                    {wordLenLabel && (
                      <span className="font-mono-num text-[11px] font-semibold text-[var(--text-muted)] shrink-0">
                        ({wordLenLabel})
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <div className="hidden md:flex items-center gap-2 px-2.5 py-1 text-[11px] font-mono-num text-[var(--text-muted)]">
                  <span>Lv.{userLevel}</span>
                  {me && me.streak >= 2 && (
                    <span className="text-amber-500 font-bold">{me.streak}x streak</span>
                  )}
                  <div className="w-12 h-1.5 rounded-full overflow-hidden studio-subtle">
                    <div
                      className="h-full bg-gradient-to-r from-blue-500 to-rose-500 transition-all duration-300"
                      style={{ width: `${Math.min(100, userXp)}%` }}
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={copyShareUrl}
                  title="Copy room invite"
                  className="w-8 h-8 rounded-xl studio-subtle flex items-center justify-center text-[var(--text-secondary)] hover:text-blue-500"
                >
                  <Share2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={toggleTheme}
                  aria-label="Toggle theme"
                  className="w-8 h-8 rounded-xl studio-subtle flex items-center justify-center text-[var(--text-secondary)] hover:text-blue-500"
                >
                  {isDark ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={toggleSound}
                  aria-label="Toggle sound"
                  className={`w-8 h-8 rounded-xl studio-subtle flex items-center justify-center ${
                    audioEnabled ? 'text-blue-500' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {audioEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  aria-label="Toggle full screen"
                  className="w-8 h-8 rounded-xl studio-subtle flex items-center justify-center text-[var(--text-secondary)] hover:text-blue-500"
                >
                  {isFullscreen ? (
                    <Minimize2 className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    sfx.tap();
                    setShowLeaveConfirm(true);
                  }}
                  className="h-8 px-2.5 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 text-rose-500 border border-rose-500/25 text-xs font-bold flex items-center gap-1"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Leave</span>
                </button>
              </div>
            </div>
          </header>

          {/* Compact Player Strip */}
          <div className="hide-on-kb shrink-0 px-2.5 sm:px-5 pb-1">
            <div className="max-w-7xl mx-auto flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {rankedPlayers.map(({ p, idx }, pos) => {
                const isDrawing = idx === drawerIndex;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      sfx.select();
                      setActionPlayer(p);
                    }}
                    className={`shrink-0 flex items-center gap-2 px-2.5 py-1 rounded-xl studio-panel hover:border-blue-500/60 transition-colors text-left ${
                      p.guessed ? 'border-emerald-500/50 bg-emerald-500/10' : ''
                    } ${isDrawing ? 'border-blue-500/65' : ''}`}
                  >
                    <span className="font-mono-num text-[11px] font-bold text-[var(--text-muted)]">
                      #{pos + 1}
                    </span>
                    <div
                      className={`w-6 h-6 rounded-full bg-gradient-to-br ${p.sigil.grad} flex items-center justify-center text-xs`}
                    >
                      {p.sigil.icon}
                    </div>
                    <div className="leading-none">
                      <div className="text-[11px] font-bold text-[var(--text-primary)] flex items-center gap-1">
                        <span>{p.name}</span>
                        {isDrawing && <span className="text-blue-500">· drawing</span>}
                        {p.guessed && <span className="text-emerald-500">✓</span>}
                      </div>
                      <div className="text-[10px] font-mono-num text-[var(--text-muted)] mt-0.5">
                        {p.score} pts{p.streak >= 2 ? ` · ${p.streak}x` : ''}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Main Workspace */}
          <main className="flex-1 min-h-0 px-2.5 sm:px-5 pb-2 max-w-7xl w-full mx-auto flex flex-col lg:grid lg:grid-cols-12 gap-2 lg:gap-3 overflow-hidden">
            {/* Canvas Column */}
            <div className="flex-1 min-h-0 lg:col-span-8 flex flex-col gap-1.5">
              <DrawingCanvas
                actions={actions}
                isDark={isDark}
                canDraw={turnActive && isMyTurn}
                activeTool={activeTool}
                activeColor={activeColor}
                activeSize={activeSize}
                burstKey={burstKey}
                bannerText={
                  !turnActive
                    ? 'Starting next turn...'
                    : isMyTurn
                      ? 'Your turn to draw'
                      : `${players[drawerIndex]?.name || 'Artist'} is sketching...`
                }
                onStartStroke={(action) => {
                  setActions((prev) => {
                    const next = [...prev, action];
                    actionsRef.current = next;
                    return next;
                  });
                  mpBroadcast({ type: 'STROKE_START', stroke: action });
                }}
                onAppendPoint={(pt) => {
                  setActions((prev) => {
                    if (!prev.length) return prev;
                    const next = prev.slice();
                    const last = next[next.length - 1];
                    next[next.length - 1] = { ...last, points: [...last.points, pt] };
                    actionsRef.current = next;
                    return next;
                  });
                  const now = Date.now();
                  if (now - lastDrawSendRef.current >= 40) {
                    lastDrawSendRef.current = now;
                    mpBroadcast({ type: 'STROKE_POINT', pt });
                  }
                }}
                onFinishStroke={(stroke) => {
                  mpBroadcast({ type: 'STROKE_SYNC', stroke });
                  maybeTriggerBotGuesses();
                }}
                onFloodFill={(action) => {
                  setActions((prev) => {
                    const next = [...prev, action];
                    actionsRef.current = next;
                    return next;
                  });
                  mpBroadcast({ type: 'FLOOD_FILL', action });
                  maybeTriggerBotGuesses();
                }}
              >
                {/* Floating score bursts */}
                {floatingPops.map((pop) => (
                  <div
                    key={pop.id}
                    className="pointer-events-none absolute top-1/3 left-1/2 font-display font-extrabold text-xl sm:text-2xl text-emerald-500 animate-score-pop drop-shadow-md whitespace-nowrap"
                  >
                    {pop.text}
                  </div>
                ))}

                {/* Reaction toasts */}
                <div className="pointer-events-none absolute top-2.5 right-2.5 flex flex-col items-end gap-1">
                  {reactionToasts.map((r) => (
                    <div
                      key={r.id}
                      className="studio-panel-strong px-3 py-1 rounded-full text-[11px] font-semibold text-[var(--text-primary)] animate-float-toast"
                    >
                      {r.text}
                    </div>
                  ))}
                </div>

                {/* Stumped reveal button */}
                {showStumped && (
                  <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10">
                    <button
                      type="button"
                      onClick={() => {
                        if (!turnActive) return;
                        if (mpMode === 'client') {
                          mpSendToHost({ type: 'STUMPED_REVEAL' });
                        } else {
                          addChat(me?.name || 'Player', 'revealed the word to learn!', 'hint');
                          finishTurn('Revealed to learn');
                        }
                      }}
                      className="animate-stumped px-4 py-2 rounded-full bg-gradient-to-r from-amber-500 to-rose-500 text-white text-xs font-bold shadow-lg flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Lightbulb className="w-3.5 h-3.5" />
                      <span>Stumped? Reveal &amp; Learn</span>
                    </button>
                  </div>
                )}
              </DrawingCanvas>

              {/* Contextual Toolbar */}
              {isMyTurn ? (
                <div className="shrink-0 studio-panel rounded-2xl px-2.5 py-1.5 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="flex items-center studio-subtle rounded-xl p-0.5 gap-0.5">
                      {(
                        [
                          { id: 'pen', icon: PenTool, title: 'Pen (B)' },
                          { id: 'highlighter', icon: Highlighter, title: 'Highlighter (H)' },
                          { id: 'fill', icon: PaintBucket, title: 'Fill Bucket (F)' },
                          { id: 'eraser', icon: Eraser, title: 'Eraser (E)' },
                        ] as const
                      ).map((t) => {
                        const Icon = t.icon;
                        const active = activeTool === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            title={t.title}
                            onClick={() => {
                              setActiveTool(t.id);
                              sfx.tap();
                            }}
                            className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                              active
                                ? 'bg-blue-600 text-white'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <Icon className="w-4 h-4" />
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center studio-subtle rounded-xl px-1 py-0.5 gap-0.5">
                      {BRUSH_SIZES.map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => {
                            setActiveSize(sz);
                            sfx.tap();
                          }}
                          className={`w-7 h-7 rounded-lg flex items-center justify-center ${
                            activeSize === sz ? 'studio-panel' : ''
                          }`}
                        >
                          <span
                            className="rounded-full block bg-[var(--text-primary)]"
                            style={{
                              width: Math.max(4, Math.min(14, sz * 0.6)),
                              height: Math.max(4, Math.min(14, sz * 0.6)),
                            }}
                          />
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      title="Undo (Z)"
                      onClick={() => {
                        if (!actions.length) return;
                        setActions((prev) => {
                          const next = prev.slice(0, -1);
                          actionsRef.current = next;
                          return next;
                        });
                        mpBroadcast({ type: 'STROKE_UNDO' });
                        sfx.tap();
                      }}
                      className="w-8 h-8 rounded-lg studio-subtle flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <Undo2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      title="Clear canvas"
                      onClick={() => {
                        setActions([]);
                        actionsRef.current = [];
                        mpBroadcast({ type: 'STROKE_CLEAR' });
                        sfx.leave();
                      }}
                      className="w-8 h-8 rounded-lg studio-subtle flex items-center justify-center text-[var(--text-secondary)] hover:text-rose-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {SWATCHES.map((hex) => {
                      const active = activeColor === hex && activeTool !== 'eraser';
                      const disp = isDark && hex === '#0f172a' ? '#f8fafc' : !isDark && hex === '#ffffff' ? '#0f172a' : hex;
                      return (
                        <button
                          key={hex}
                          type="button"
                          aria-label={`Color ${hex}`}
                          onClick={() => {
                            setActiveColor(hex);
                            if (activeTool === 'eraser') setActiveTool('pen');
                            sfx.tap();
                          }}
                          className={`w-6 h-6 rounded-full border border-black/15 dark:border-white/25 transition-transform duration-150 ${
                            active ? 'scale-115 ring-2 ring-blue-500 ring-offset-1 ring-offset-[var(--surface-card)]' : ''
                          }`}
                          style={{ backgroundColor: disp }}
                        />
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="hide-on-kb shrink-0 studio-panel rounded-2xl px-3 py-1.5 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
                  <span className="text-[11px] font-medium text-[var(--text-muted)] whitespace-nowrap">
                    React to sketch:
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {['Clever!', 'Hilarious!', 'Clean line!'].map((label) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => {
                          sfx.reaction();
                          addXp(5);
                          spawnReaction(`Sent ${label}`);
                          if (mpMode === 'host') {
                            mpBroadcast({
                              type: 'REACTION',
                              senderName: me?.name || playerName,
                              reaction: label,
                            });
                          } else if (mpMode === 'client') {
                            mpSendToHost({
                              type: 'REACTION',
                              senderName: me?.name || playerName,
                              reaction: label,
                            });
                          }
                        }}
                        className="px-3 py-1 rounded-xl studio-subtle hover:border-blue-500/60 text-[11px] font-semibold text-[var(--text-primary)] whitespace-nowrap"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Guess Feed Column */}
            <aside className="guess-panel-kb shrink-0 h-[168px] sm:h-[200px] lg:h-auto lg:col-span-4 studio-panel-strong rounded-2xl flex flex-col overflow-hidden">
              <div
                ref={chatScrollRef}
                className="flex-1 overflow-y-auto px-3 py-2 space-y-1.5 text-xs"
              >
                {chat.map((msg) => {
                  const toneCls =
                    msg.tone === 'success'
                      ? 'bg-emerald-500/12 text-emerald-500 border-emerald-500/25 font-semibold'
                      : msg.tone === 'hint'
                        ? 'bg-amber-500/12 text-amber-500 border-amber-500/25 font-medium'
                        : msg.tone === 'warn'
                          ? 'bg-rose-500/12 text-rose-500 border-rose-500/25 font-medium'
                          : msg.tone === 'system'
                            ? 'bg-blue-500/10 text-blue-500 border-blue-500/20 font-medium'
                            : 'studio-subtle text-[var(--text-secondary)] border-[var(--border-hairline)]';
                  return (
                    <div
                      key={msg.id}
                      className={`px-2.5 py-1.5 rounded-xl border leading-snug ${toneCls}`}
                    >
                      <span className="font-bold mr-1">{msg.sender}:</span>
                      <span>{msg.text}</span>
                    </div>
                  );
                })}
              </div>

              <div className="shrink-0 px-3 py-1.5 border-t border-[var(--border-hairline)] studio-subtle flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono-num text-[10px] font-bold text-blue-500">
                    R{currentRound}/{totalRounds}
                  </span>
                  <span className="font-display font-bold tracking-wider text-[var(--text-primary)] whitespace-pre truncate">
                    {wordDisplay}
                  </span>
                </div>
                <span className="font-mono-num text-[11px] font-bold text-[var(--text-muted)] shrink-0">
                  {timerSeconds}s
                </span>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = guessInput.trim();
                  if (!clean || !turnActive || isMyTurn || userGuessed) return;
                  if (mpMode === 'client') {
                    mpSendToHost({ type: 'GUESS_SUBMIT', text: clean });
                  } else {
                    processGuessOnHost(myId, clean);
                  }
                  setGuessInput('');
                  if (window.innerWidth >= 1024) guessInputRef.current?.focus();
                }}
                className="shrink-0 p-2 border-t border-[var(--border-hairline)] flex items-center gap-2"
              >
                <input
                  ref={guessInputRef}
                  type="text"
                  value={guessInput}
                  disabled={!turnActive || isMyTurn || userGuessed}
                  onChange={(e) => setGuessInput(e.target.value)}
                  autoComplete="off"
                  placeholder={
                    isMyTurn
                      ? 'You are drawing...'
                      : userGuessed
                        ? 'You guessed it!'
                        : 'Type your guess...'
                  }
                  className="flex-1 text-sm studio-subtle rounded-xl px-3 py-2 text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={!turnActive || isMyTurn || userGuessed}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shrink-0 disabled:opacity-50"
                >
                  Send
                </button>
              </form>
            </aside>
          </main>
        </section>
      )}

      {/* ==================== MODALS ==================== */}
      {pickerChoices && (
        <WordPickerModal
          choices={pickerChoices}
          secondsLeft={pickerSecs}
          onPick={(picked) => {
            if (pickerIntervalRef.current) {
              clearInterval(pickerIntervalRef.current);
              pickerIntervalRef.current = null;
            }
            sfx.select();
            setPickerChoices(null);
            if (mpMode === 'client') {
              mpSendToHost({ type: 'WORD_PICKED', wordObj: picked });
            } else {
              launchActiveTurn(picked);
            }
          }}
        />
      )}

      {discovery && (
        <DiscoveryModal
          word={discovery.word}
          reason={discovery.reason}
          secondsLeft={discovery.secs}
          snapshot={discovery.snapshot}
          onContinue={() => {
            sfx.tap();
            if (mpMode === 'client') setDiscovery(null);
            else advanceAfterDiscoveryRef.current();
          }}
        />
      )}

      {showPodium && (
        <PodiumModal
          roomName={roomName}
          roomCode={roomCode}
          totalRounds={totalRounds}
          players={players}
          snapshots={snapshots}
          shareUrl={getShareUrl()}
          onPlayAgain={() => {
            sfx.select();
            if (mpMode === 'host') {
              void launchHostMultiplayerMatch();
            } else if (mpMode === 'client') {
              toast('Waiting for host to start rematch!');
            } else {
              startSoloMatch(lastMatchOptsRef.current);
            }
          }}
          onBackToLobby={handleLeaveToLobby}
          onCopyChallenge={copyShareUrl}
          onToast={toast}
        />
      )}

      {showCreateRoom && (
        <CreateRoomModal
          onClose={() => setShowCreateRoom(false)}
          onCreate={(opts) => {
            void openPrivateRoom({
              ...opts,
              asClient: false,
            });
          }}
        />
      )}

      {showRoomLobby && (
        <RoomLobbyModal
          roomName={roomName}
          roomCode={roomCode}
          rounds={totalRounds}
          duration={turnDuration}
          shareUrl={getShareUrl()}
          statusText={roomStatusText}
          statusTone={roomStatusTone}
          peers={
            connectedPeers.length
              ? connectedPeers
              : [{ id: myId, name: playerName, sigil: selectedSigil, level: userLevel, isHost: true }]
          }
          myId={myId}
          isHost={mpMode !== 'client'}
          onCopyLink={copyShareUrl}
          onNativeShare={() => {
            const url = getShareUrl();
            if (navigator.share) {
              navigator
                .share({
                  title: 'Join my Looma game!',
                  text: `Draw & guess with me in Looma (${roomCode})`,
                  url,
                })
                .catch(copyShareUrl);
            } else {
              copyShareUrl();
            }
          }}
          onStartLive={() => void launchHostMultiplayerMatch()}
          onClose={() => {
            setShowRoomLobby(false);
            mpCleanup();
          }}
        />
      )}

      {showMatchmaking && (
        <MatchmakingModal
          peers={
            connectedPeers.length
              ? connectedPeers
              : [{ id: myId, name: playerName, sigil: selectedSigil, level: userLevel, isHost: true }]
          }
          myId={myId}
          isHost={mpMode !== 'client'}
          showAiOption={mmShowAiOption}
          onStartLiveNow={() => void launchHostMultiplayerMatch()}
          onPlaySoloWithAi={() => startSoloMatch()}
          onCancel={() => {
            clearAllTimers();
            setShowMatchmaking(false);
            mpCleanup();
          }}
        />
      )}

      {showFriends && (
        <FriendsModal
          myHandle={verifiedHandleRef.current || sanitizeHandle(playerName)}
          friends={friends}
          incoming={incomingReqs}
          sent={sentReqs}
          cloudRows={cloudFriendRows}
          squadMembers={squadMembers}
          onCopyMyHandle={() => {
            const h = verifiedHandleRef.current || sanitizeHandle(playerName);
            navigator.clipboard?.writeText(h).catch(() => {});
            toast(`Copied @${h}`);
          }}
          onSearch={handleSearchFriends}
          onSendRequest={(u, tid) => void handleSendFriendRequest(u, tid)}
          onAcceptRequest={(name) => void handleAcceptFriend(name)}
          onDeclineRequest={(name) => void handleDeclineFriend(name)}
          onToggleSquad={(name) => {
            setSquadMembers((prev) => {
              if (prev.includes(name)) return prev.filter((x) => x !== name);
              if (prev.length >= 3) {
                toast('Squad full (4/4).');
                return prev;
              }
              return [...prev, name];
            });
            sfx.tap();
          }}
          onRemoveFriend={(name) => void handleRemoveFriend(name)}
          onClose={() => setShowFriends(false)}
        />
      )}

      {showAccount && (
        <AccountModal
          handle={verifiedHandleRef.current || sanitizeHandle(playerName)}
          statusText={
            !cloudConnected
              ? 'Local mode (connects when online)'
              : sbUser && !sbUser.is_anonymous && sbUser.email
                ? `Signed in as ${sbUser.email}`
                : 'Guest cloud sync active'
          }
          isAnon={!sbUser || Boolean(sbUser.is_anonymous || !sbUser.email)}
          onSignUp={async (email, pass) => {
            if (!sb) return;
            const { error } = await sb.auth.signUp({ email, password: pass });
            if (error) toast(error.message);
            else {
              toast('Account saved! Check email if required.');
              setShowAccount(false);
              void initSupabase();
            }
          }}
          onSignIn={async (email, pass) => {
            if (!sb) return;
            const { error } = await sb.auth.signInWithPassword({ email, password: pass });
            if (error) toast(error.message);
            else {
              toast('Signed in!');
              setShowAccount(false);
              void initSupabase();
            }
          }}
          onSignOut={async () => {
            if (!sb) return;
            await sb.auth.signOut();
            toast('Signed out');
            setShowAccount(false);
            void initSupabase();
          }}
          onClose={() => setShowAccount(false)}
        />
      )}

      {actionPlayer && (
        <PlayerActionModal
          player={actionPlayer}
          isSelf={actionPlayer.id === myId}
          isFriend={friends.some((f) => f.toLowerCase() === actionPlayer.name.toLowerCase())}
          isPending={sentReqs.some((s) => s.toLowerCase() === actionPlayer.name.toLowerCase())}
          isMuted={mutedIds.has(actionPlayer.id)}
          votes={kickVotes[actionPlayer.id]?.length || 0}
          votesNeeded={Math.max(2, Math.ceil(players.length / 2))}
          onHighFive={() => {
            sfx.reaction();
            addXp(5);
            spawnReaction(`High-fived ${actionPlayer.name}!`);
            setActionPlayer(null);
          }}
          onAddFriend={() => {
            void handleSendFriendRequest(actionPlayer.name, actionPlayer.id);
            setActionPlayer(null);
          }}
          onToggleMute={() => {
            setMutedIds((prev) => {
              const next = new Set(prev);
              if (next.has(actionPlayer.id)) {
                next.delete(actionPlayer.id);
                toast(`Unmuted ${actionPlayer.name}`);
              } else {
                next.add(actionPlayer.id);
                toast(`Muted ${actionPlayer.name}`);
              }
              return next;
            });
            setActionPlayer(null);
          }}
          onVoteKick={() => {
            if (mpMode === 'client') {
              mpSendToHost({ type: 'KICK_VOTE', targetId: actionPlayer.id });
              toast(`Vote submitted for ${actionPlayer.name}`);
            } else {
              processKickVote(myId, actionPlayer.id);
            }
            setActionPlayer(null);
          }}
          onClose={() => setActionPlayer(null)}
        />
      )}

      {showLeaveConfirm && (
        <LeaveConfirmModal
          onCancel={() => setShowLeaveConfirm(false)}
          onConfirm={handleLeaveToLobby}
        />
      )}

      {bannerToast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[70] px-4 py-2 rounded-full bg-slate-950 text-white text-xs font-semibold shadow-xl border border-white/15 animate-pop-in">
          {bannerToast}
        </div>
      )}
    </div>
  );
}

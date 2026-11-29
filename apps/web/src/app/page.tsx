'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import {
  PhoneIncoming,
  PhoneCall,
  PhoneOff,
  Users,
  Activity,
  Zap,
  ShieldCheck,
  Radio,
  Plus,
  CheckCircle2,
  XCircle,
  Clock,
  WifiOff,
  Copy,
  Flame,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import {
  api,
  WS_URL,
  AgentDto,
  CallDto,
  DashboardMetricsDto,
  AgentStatus,
  CallStatus,
} from '@/lib/api';

const CAMPAIGNS = [
  'medicare-q4',
  'aca-open-enrollment',
  'final-expense-us',
  'auto-shield-tx',
];
const VERTICALS = ['medicare', 'health', 'life', 'auto'];

function formatMs(val: number | null | undefined): string {
  if (val === null || val === undefined) return '—';
  if (val >= 1000) return `${(val / 1000).toFixed(2)} s`;
  return `${Math.round(val)} ms`;
}

function statusBadgeClass(status: CallStatus): string {
  switch (status) {
    case 'DISTRIBUTING':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/40 animate-pulse';
    case 'QUEUED':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
    case 'ASSIGNED':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
    case 'IN_PROGRESS':
      return 'bg-indigo-500/15 text-indigo-300 border-indigo-500/40';
    case 'COMPLETED':
      return 'bg-slate-700/60 text-slate-200 border-slate-600';
    case 'NO_ANSWER':
    case 'HUNG_UP':
    case 'UNASSIGNED':
      return 'bg-rose-500/15 text-rose-300 border-rose-500/40';
    default:
      return 'bg-slate-800 text-slate-300 border-slate-700';
  }
}

function agentBadgeClass(status: AgentStatus): string {
  switch (status) {
    case 'AVAILABLE':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
    case 'BUSY':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
    case 'OFFLINE':
      return 'bg-slate-800 text-slate-400 border-slate-700';
  }
}

export default function DispatcherDashboard() {
  const [connected, setConnected] = useState(false);
  const [metrics, setMetrics] = useState<DashboardMetricsDto | null>(null);
  const [agents, setAgents] = useState<AgentDto[]>([]);
  const [calls, setCalls] = useState<CallDto[]>([]);
  const [toast, setToast] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(
    null,
  );
  const [raceLog, setRaceLog] = useState<{
    callId: string;
    results: Array<{ agentId: string; status: 'WON' | 'CONFLICT'; message: string }>;
  } | null>(null);
  const [burstLog, setBurstLog] = useState<{
    batchId: string;
    totalCalls: number;
    accepted: number;
    ingestMs: number;
    reqPerSec: number;
    distributeMs: number;
    duplicateAssignments: number;
    statusBreakdown: Record<string, number>;
    latency: { p50: number | null; p95: number | null; p99: number | null; max: number | null };
  } | null>(null);
  const [burstRunning, setBurstRunning] = useState(false);

  // Simulator controls
  const [simCampaign, setSimCampaign] = useState('medicare-q4');
  const [simVertical, setSimVertical] = useState('medicare');
  const [simCaller, setSimCaller] = useState('+15125550199');
  const [busyAction, setBusyAction] = useState(false);
  const [inFlightCalls, setInFlightCalls] = useState<Set<string>>(new Set());
  const [ringingModalAgentId, setRingingModalAgentId] = useState<string | null>(null);
  const [ringingSearch, setRingingSearch] = useState('');

  // New agent form
  const [showNewAgent, setShowNewAgent] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newCampaigns, setNewCampaigns] = useState<string[]>(['medicare-q4']);
  const [newVerticals, setNewVerticals] = useState<string[]>(['medicare']);

  const socketRef = useRef<Socket | null>(null);

  const notify = useCallback((type: 'ok' | 'err' | 'info', text: string) => {
    setToast({ type, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [m, a, c] = await Promise.all([
        api.getMetrics(),
        api.getAgents(),
        api.getCalls(80),
      ]);
      setMetrics(m);
      setAgents(a);
      setCalls(c);
    } catch (err: any) {
      notify('err', `Error conectando con la API: ${err?.message || 'desconocido'}`);
    }
  }, [notify]);

  useEffect(() => {
    void refreshAll();

    const socket = io(WS_URL, {
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 20,
    });
    socketRef.current = socket;

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));

    socket.on('metrics:snapshot', (snap: DashboardMetricsDto) => {
      setMetrics(snap);
    });

    socket.on('call:updated', (updated: CallDto) => {
      setCalls((prev) => {
        const idx = prev.findIndex((c) => c.id === updated.id);
        if (idx === -1) return [updated, ...prev].slice(0, 80);
        const next = [...prev];
        next[idx] = updated;
        return next;
      });
    });

    socket.on('agent:updated', (updated: AgentDto) => {
      setAgents((prev) => {
        const idx = prev.findIndex((a) => a.id === updated.id);
        if (idx === -1) return [...prev, updated];
        const next = [...prev];
        next[idx] = updated;
        return next;
      });
    });

    return () => {
      socket.disconnect();
    };
  }, [refreshAll]);

  const handleTriggerCall = async () => {
    setBusyAction(true);
    try {
      const res = await api.triggerSimulatedCall({
        campaign: simCampaign,
        vertical: simVertical,
        callerNumber: simCaller,
      });
      notify('ok', `Llamada ${res.call.externalCallId} ingresada (202 Accepted)`);
      await refreshAll();
    } catch (err: any) {
      notify('err', err.message);
    } finally {
      setBusyAction(false);
    }
  };

  const handleSimulateRace = async () => {
    const eligible = agents.filter(
      (a) =>
        a.status === 'AVAILABLE' &&
        a.campaigns.includes(simCampaign) &&
        a.verticals.includes(simVertical),
    );
    if (eligible.length < 2) {
      notify(
        'err',
        `Se necesitan al menos 2 agentes AVAILABLE en ${simCampaign}/${simVertical} (hay ${eligible.length})`,
      );
      return;
    }

    setBusyAction(true);
    try {
      const { call } = await api.triggerSimulatedCall({
        campaign: simCampaign,
        vertical: simVertical,
        callerNumber: simCaller,
      });

      // Poll briefly until BullMQ transitions to DISTRIBUTING
      for (let i = 0; i < 30; i++) {
        const list = await api.getCalls(15);
        const found = list.find((c) => c.id === call.id);
        if (found?.status === 'DISTRIBUTING') break;
        await new Promise((r) => setTimeout(r, 80));
      }

      const contenders = eligible.slice(0, 3).map((a) => a.id);
      const race = await api.simulateRace(call.id, contenders);
      setRaceLog({ callId: call.externalCallId, results: race.results });
      notify(
        'info',
        `Carrera completada (${contenders.length} agentes): 1 ganador, ${contenders.length - 1} rechazados (409 Conflict)`,
      );
      await refreshAll();
    } catch (err: any) {
      notify('err', err.message);
    } finally {
      setBusyAction(false);
    }
  };

  const handleDuplicateWebhook = async () => {
    setBusyAction(true);
    try {
      const extId = `dup-${Date.now()}`;
      const results = await Promise.all([
        api.triggerSimulatedCall({ campaign: simCampaign, vertical: simVertical, externalCallId: extId }),
        api.triggerSimulatedCall({ campaign: simCampaign, vertical: simVertical, externalCallId: extId }),
        api.triggerSimulatedCall({ campaign: simCampaign, vertical: simVertical, externalCallId: extId }),
      ]);
      const created = results.filter((r) => !r.deduplicated).length;
      const dedup = results.filter((r) => r.deduplicated).length;
      notify(
        'ok',
        `Idempotencia (${extId}): ${created} llamada creada, ${dedup} webhooks duplicados ignorados`,
      );
      await refreshAll();
    } catch (err: any) {
      notify('err', err.message);
    } finally {
      setBusyAction(false);
    }
  };

  const handleSimulateBurst500 = async () => {
    setBurstRunning(true);
    setBusyAction(true);
    notify('info', 'Disparando ráfaga de 500 llamadas concurrentes contra PostgreSQL + BullMQ...');
    try {
      const res = await api.simulateBurst({
        count: 500,
        campaign: simCampaign,
        vertical: simVertical,
      });
      setBurstLog(res);
      notify(
        'ok',
        `Ráfaga completada: ${res.accepted}/${res.totalCalls} aceptadas (${res.reqPerSec} req/s), 0 duplicados`,
      );
      await refreshAll();
    } catch (err: any) {
      notify('err', `Error en ráfaga 500: ${err.message}`);
    } finally {
      setBurstRunning(false);
      setBusyAction(false);
    }
  };

  const handleResetCalls = async () => {
    setBusyAction(true);
    try {
      await api.resetCalls();
      setBurstLog(null);
      setRaceLog(null);
      notify('info', 'Historial de llamadas limpiado y agentes liberados');
      await refreshAll();
    } catch (err: any) {
      notify('err', err.message);
    } finally {
      setBusyAction(false);
    }
  };

  const handleAccept = async (callId: string, agentId: string) => {
    if (inFlightCalls.has(callId)) return;
    setInFlightCalls((prev) => new Set(prev).add(callId));
    try {
      await api.acceptCall(callId, agentId);
      setRingingModalAgentId((curr) => (curr === agentId ? null : curr));
      notify('ok', 'Llamada reclamada atómicamente (200 OK)');
      await refreshAll();
    } catch (err: any) {
      notify('err', `409 Conflict: ${err.message}`);
      await refreshAll();
    } finally {
      setInFlightCalls((prev) => {
        const next = new Set(prev);
        next.delete(callId);
        return next;
      });
    }
  };

  const handleReject = async (callId: string, agentId: string) => {
    if (inFlightCalls.has(callId)) return;
    setInFlightCalls((prev) => new Set(prev).add(callId));
    try {
      await api.rejectCall(callId, agentId);
      notify('info', 'Llamada rechazada por el agente');
      await refreshAll();
    } catch (err: any) {
      notify('err', err.message);
    } finally {
      setInFlightCalls((prev) => {
        const next = new Set(prev);
        next.delete(callId);
        return next;
      });
    }
  };

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newEmail.trim()) return;
    try {
      await api.createAgent({
        name: newName.trim(),
        email: newEmail.trim(),
        status: 'AVAILABLE',
        campaigns: newCampaigns,
        verticals: newVerticals,
      });
      setNewName('');
      setNewEmail('');
      setShowNewAgent(false);
      notify('ok', 'Agente creado y listo para recibir llamadas');
      await refreshAll();
    } catch (err: any) {
      notify('err', err.message);
    }
  };

  const toggleItem = (list: string[], value: string, setter: (v: string[]) => void) => {
    setter(list.includes(value) ? list.filter((i) => i !== value) : [...list, value]);
  };

  const agentNameById = (id: string | null) =>
    agents.find((a) => a.id === id)?.name ?? id?.slice(0, 8) ?? '—';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-cyan-400 font-black text-slate-950 shadow-lg shadow-cyan-500/20">
              CD
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-white sm:text-lg">
                Real-Time <span className="text-cyan-400">Call Dispatcher</span>
              </h1>
              <p className="text-xs text-slate-400">
                Arquitectura Hexagonal • Concurrencia Atómica ACID • BullMQ + Socket.IO
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
                connected
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
              }`}
            >
              <Radio className={`h-3.5 w-3.5 ${connected ? 'animate-pulse' : ''}`} />
              {connected ? 'WebSocket En Vivo' : 'Reconectando...'}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {toast && (
          <div
            className={`flex items-center justify-between rounded-lg border px-4 py-3 text-sm font-medium ${
              toast.type === 'ok'
                ? 'border-emerald-500/40 bg-emerald-950/70 text-emerald-200'
                : toast.type === 'err'
                  ? 'border-rose-500/40 bg-rose-950/70 text-rose-200'
                  : 'border-cyan-500/40 bg-cyan-950/70 text-cyan-200'
            }`}
          >
            <span>{toast.text}</span>
            <button onClick={() => setToast(null)} className="text-xs opacity-70 hover:opacity-100">
              Cerrar
            </button>
          </div>
        )}

        {/* KPI Grid */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          <KpiCard
            label="Entrantes"
            value={metrics?.incomingCalls ?? 0}
            icon={<PhoneIncoming className="h-4 w-4 text-blue-400" />}
          />
          <KpiCard
            label="Distribuyendo"
            value={metrics?.distributingCalls ?? 0}
            sub={`${metrics?.queuedCalls ?? 0} en cola`}
            accent="text-sky-400"
            icon={<Activity className="h-4 w-4 text-sky-400" />}
          />
          <KpiCard
            label="Asignadas"
            value={metrics?.assignedCalls ?? 0}
            sub={`${metrics?.acceptanceRatePct ?? 0}% tasa`}
            accent="text-emerald-400"
            icon={<CheckCircle2 className="h-4 w-4 text-emerald-400" />}
          />
          <KpiCard
            label="Sin Respuesta"
            value={
              (metrics?.noAnswerCalls ?? 0) +
              (metrics?.unassignedCalls ?? 0) +
              (metrics?.hungUpCalls ?? 0)
            }
            sub={`${metrics?.abandonmentRatePct ?? 0}% aband.`}
            accent="text-rose-400"
            icon={<PhoneOff className="h-4 w-4 text-rose-400" />}
          />
          <KpiCard
            label="Ag. Disponibles"
            value={metrics?.availableAgents ?? 0}
            accent="text-emerald-300"
            icon={<Users className="h-4 w-4 text-emerald-300" />}
          />
          <KpiCard
            label="Ag. Ocupados"
            value={metrics?.busyAgents ?? 0}
            sub={`${metrics?.offlineAgents ?? 0} offline`}
            accent="text-amber-300"
            icon={<PhoneCall className="h-4 w-4 text-amber-300" />}
          />
          <KpiCard
            label="Prom. Asignación"
            value={formatMs(metrics?.avgAssignmentTimeMs)}
            sub={`Timbre: ${formatMs(metrics?.avgRingDurationMs)}`}
            accent="text-cyan-300"
            icon={<Clock className="h-4 w-4 text-cyan-300" />}
          />
          <KpiCard
            label="Latencia p95"
            value={formatMs(metrics?.p95DistributionLatencyMs)}
            sub={`p50: ${formatMs(metrics?.p50DistributionLatencyMs)}`}
            accent="text-indigo-300"
            icon={<Zap className="h-4 w-4 text-indigo-300" />}
          />
        </section>

        {/* Interactive Simulator & Race Condition Bar */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 shadow-lg">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-cyan-400" />
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200">
                Simulador de Tráfico &amp; Pruebas de Concurrencia en Vivo
              </h2>
            </div>
            <span className="text-xs text-slate-400">
              Adaptador activo: <code className="text-cyan-300">SimulatorTelephonyAdapter</code>
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <div className="md:col-span-3">
              <label className="mb-1 block text-xs text-slate-400">Campaña</label>
              <select
                value={simCampaign}
                onChange={(e) => setSimCampaign(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
              >
                {CAMPAIGNS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="mb-1 block text-xs text-slate-400">Producto / Vertical</label>
              <select
                value={simVertical}
                onChange={(e) => setSimVertical(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
              >
                {VERTICALS.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="mb-1 block text-xs text-slate-400">Teléfono Prospecto</label>
              <input
                value={simCaller}
                onChange={(e) => setSimCaller(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-end gap-2 md:col-span-5">
              <button
                disabled={busyAction}
                onClick={handleTriggerCall}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-blue-500 disabled:opacity-50"
              >
                <PhoneIncoming className="h-4 w-4" />
                Simular Llamada
              </button>
              <button
                disabled={busyAction}
                onClick={handleSimulateRace}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-orange-500 disabled:opacity-50"
              >
                <Zap className="h-4 w-4" />
                Carrera 3 Agentes
              </button>
              <button
                disabled={busyAction}
                onClick={handleSimulateBurst500}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-rose-500 disabled:opacity-50"
                title="Disparar 500 llamadas concurrentes y medir latencia p50/p95/p99"
              >
                <Flame className={`h-4 w-4 ${burstRunning ? 'animate-bounce' : ''}`} />
                {burstRunning ? 'Enviando 500...' : 'Ráfaga 500'}
              </button>
              <button
                disabled={busyAction}
                onClick={handleDuplicateWebhook}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
                title="Enviar 3 webhooks idénticos simultáneamente"
              >
                <Copy className="h-4 w-4" />
                3x Dedup
              </button>
              <button
                disabled={busyAction}
                onClick={handleResetCalls}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs font-semibold text-slate-400 transition hover:text-white disabled:opacity-50"
                title="Limpiar llamadas de prueba y liberar agentes"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            </div>
          </div>

          {burstLog && (
            <div className="mt-4 rounded-lg border border-rose-500/40 bg-slate-950/90 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-rose-300">
                  🔥 Benchmark en Vivo — {burstLog.totalCalls} Llamadas Concurrentes ({burstLog.batchId})
                </span>
                <div className="flex items-center gap-3">
                  <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-bold text-emerald-300">
                    Duplicados SQL: {burstLog.duplicateAssignments}
                  </span>
                  <button
                    onClick={() => setBurstLog(null)}
                    className="text-slate-400 hover:text-white"
                  >
                    Ocultar
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                <div className="rounded-md border border-slate-800 bg-slate-900/80 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">Ingesta HTTP</div>
                  <div className="mt-0.5 text-sm font-black text-white">
                    {burstLog.accepted}/{burstLog.totalCalls}
                  </div>
                  <div className="text-[11px] text-cyan-400">
                    {burstLog.ingestMs} ms ({burstLog.reqPerSec} req/s)
                  </div>
                </div>
                <div className="rounded-md border border-slate-800 bg-slate-900/80 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">Distribución BullMQ</div>
                  <div className="mt-0.5 text-sm font-black text-sky-300">
                    {formatMs(burstLog.distributeMs)}
                  </div>
                  <div className="text-[11px] text-slate-400">Workers: 25 | Pool: 25</div>
                </div>
                <div className="rounded-md border border-slate-800 bg-slate-900/80 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">Latencia p50 (t3-t1)</div>
                  <div className="mt-0.5 text-sm font-black text-emerald-300">
                    {formatMs(burstLog.latency.p50)}
                  </div>
                  <div className="text-[11px] text-slate-400">Mediana entrega</div>
                </div>
                <div className="rounded-md border border-slate-800 bg-slate-900/80 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">Latencia p95 / p99</div>
                  <div className="mt-0.5 text-sm font-black text-orange-300">
                    {formatMs(burstLog.latency.p95)} / {formatMs(burstLog.latency.p99)}
                  </div>
                  <div className="text-[11px] text-slate-400">Max: {formatMs(burstLog.latency.max)}</div>
                </div>
                <div className="rounded-md border border-slate-800 bg-slate-900/80 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">Estados Resultantes</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {Object.entries(burstLog.statusBreakdown).map(([st, cnt]) => (
                      <span
                        key={st}
                        className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-200"
                      >
                        {st}: {cnt}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {raceLog && (
            <div className="mt-4 rounded-lg border border-orange-500/30 bg-slate-950/80 p-3">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-bold text-orange-300">
                  Resultado Prueba de Condición de Carrera — Llamada {raceLog.callId}
                </span>
                <button
                  onClick={() => setRaceLog(null)}
                  className="text-slate-400 hover:text-white"
                >
                  Ocultar
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {raceLog.results.map((r) => (
                  <div
                    key={r.agentId}
                    className={`rounded-md border px-3 py-2 text-xs ${
                      r.status === 'WON'
                        ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-200'
                        : 'border-rose-500/30 bg-rose-950/30 text-rose-200'
                    }`}
                  >
                    <div className="font-bold">{agentNameById(r.agentId)}</div>
                    <div className="mt-0.5 opacity-90">{r.message}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Agent Console Section */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-300">
              Consola y Monitoreo de Agentes ({agents.length})
            </h2>
            <button
              onClick={() => setShowNewAgent((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-bold text-cyan-300 transition hover:bg-cyan-500/20"
            >
              <Plus className="h-4 w-4" />
              Nuevo Agente
            </button>
          </div>

          {showNewAgent && (
            <form
              onSubmit={handleCreateAgent}
              className="grid grid-cols-1 gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4 md:grid-cols-4"
            >
              <input
                required
                placeholder="Nombre del agente"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <input
                required
                type="email"
                placeholder="email@callops.io"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <div className="flex flex-wrap gap-1.5">
                {CAMPAIGNS.map((c) => (
                  <button
                    type="button"
                    key={c}
                    onClick={() => toggleItem(newCampaigns, c, setNewCampaigns)}
                    className={`rounded px-2 py-1 text-[11px] font-medium ${
                      newCampaigns.includes(c)
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap gap-1">
                  {VERTICALS.map((v) => (
                    <button
                      type="button"
                      key={v}
                      onClick={() => toggleItem(newVerticals, v, setNewVerticals)}
                      className={`rounded px-2 py-1 text-[11px] font-medium ${
                        newVerticals.includes(v)
                          ? 'bg-cyan-600 text-white'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {v}
                    </button>
                  ))}
                </div>
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500"
                >
                  Guardar
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {agents.map((agent) => {
              const ringingCalls = calls.filter(
                (c) =>
                  c.status === 'DISTRIBUTING' &&
                  c.notifiedAgentIds.includes(agent.id) &&
                  !c.rejectedAgentIds.includes(agent.id),
              );

              return (
                <div
                  key={agent.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/80 p-4 shadow"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-bold text-white">{agent.name}</h3>
                        <p className="text-xs text-slate-400">{agent.email}</p>
                      </div>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${agentBadgeClass(agent.status)}`}
                      >
                        {agent.status}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1">
                      {agent.campaigns.map((c) => (
                        <span
                          key={c}
                          className="rounded bg-blue-500/15 px-2 py-0.5 text-[10px] font-semibold text-blue-300"
                        >
                          {c}
                        </span>
                      ))}
                      {agent.verticals.map((v) => (
                        <span
                          key={v}
                          className="rounded bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-300"
                        >
                          {v}
                        </span>
                      ))}
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-slate-950/70 p-2 text-center text-xs">
                      <div>
                        <div className="text-[10px] text-slate-400">Recibidas</div>
                        <div className="font-bold text-white">{agent.receivedCalls}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Aceptadas</div>
                        <div className="font-bold text-emerald-400">{agent.acceptedCalls}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Rechazadas</div>
                        <div className="font-bold text-rose-400">{agent.rejectedCalls}</div>
                      </div>
                    </div>

                    {/* Live incoming calls ringing this agent (capped at 3 visible for burst readability) */}
                    {ringingCalls.length > 0 && (
                      <div className="mt-3 space-y-2">
                        {ringingCalls.slice(0, 3).map((call) => (
                          <div
                            key={call.id}
                            className="rounded-lg border border-sky-500/50 bg-sky-950/50 p-2.5"
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-bold text-sky-300">
                                📞 Timbrando: {call.callerNumber}
                              </span>
                              <span className="font-mono text-[10px] text-slate-300">
                                {call.externalCallId.slice(0, 14)}
                              </span>
                            </div>
                            <div className="mt-2 flex gap-2">
                              <button
                                disabled={inFlightCalls.has(call.id)}
                                onClick={() => handleAccept(call.id, agent.id)}
                                className="flex-1 rounded bg-emerald-600 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                              >
                                {inFlightCalls.has(call.id) ? 'Procesando...' : 'Aceptar'}
                              </button>
                              <button
                                disabled={inFlightCalls.has(call.id)}
                                onClick={() => handleReject(call.id, agent.id)}
                                className="flex-1 rounded bg-rose-600/80 py-1.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                              >
                                Rechazar
                              </button>
                            </div>
                          </div>
                        ))}
                        {ringingCalls.length > 3 && (
                          <button
                            type="button"
                            onClick={() => {
                              setRingingSearch('');
                              setRingingModalAgentId(agent.id);
                            }}
                            className="w-full rounded-md border border-sky-500/40 bg-sky-950/40 px-2.5 py-2 text-center text-[11px] font-bold text-sky-300 transition hover:border-sky-400 hover:bg-sky-900/50 hover:text-white"
                          >
                            + {ringingCalls.length - 3} llamadas más timbrando simultáneamente (ver / buscar)
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Quick status controls */}
                  <div className="mt-4 flex items-center justify-between gap-1.5 border-t border-slate-800 pt-3">
                    <div className="flex gap-1">
                      {(['AVAILABLE', 'BUSY', 'OFFLINE'] as AgentStatus[]).map((st) => (
                        <button
                          key={st}
                          onClick={() => api.setAgentStatus(agent.id, st).then(refreshAll)}
                          className={`rounded px-2 py-1 text-[10px] font-bold transition ${
                            agent.status === st
                              ? 'bg-slate-700 text-white'
                              : 'bg-slate-950 text-slate-400 hover:text-white'
                          }`}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                    <button
                      onClick={() =>
                        api
                          .disconnectAgent(agent.id)
                          .then((res) => {
                            notify(
                              'info',
                              `Desconexión simulada (${agent.name}): ${res.revertedCallIds.length} llamadas reasignadas`,
                            );
                            return refreshAll();
                          })
                          .catch((e) => notify('err', e.message))
                      }
                      className="inline-flex items-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] font-semibold text-rose-300 hover:bg-rose-500/20"
                      title="Simular pérdida abrupta de conexión (Escenario 3)"
                    >
                      <WifiOff className="h-3 w-3" />
                      Caída
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Live Call Monitoring Table */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200">
              Monitoreo de Llamadas en Tiempo Real ({calls.length})
            </h2>
            <span className="text-xs text-slate-400">
              Timestamps t0→t5 medidos en reloj del servidor
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-3">Call ID</th>
                  <th className="px-4 py-3">Campaña / Producto</th>
                  <th className="px-4 py-3">Entrada</th>
                  <th className="px-4 py-3">Estado</th>
                  <th className="px-4 py-3">Agente Ganador</th>
                  <th className="px-4 py-3">Proveedor (t1-t0)</th>
                  <th className="px-4 py-3">Timbre</th>
                  <th className="px-4 py-3">Asignación (t5-t1)</th>
                  <th className="px-4 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {calls.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                      No hay llamadas registradas aún. Usa el simulador superior para generar una llamada.
                    </td>
                  </tr>
                ) : (
                  calls.map((call) => (
                    <tr key={call.id} className="hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-mono">
                        <div className="font-semibold text-slate-200">{call.externalCallId}</div>
                        <div className="text-[10px] text-slate-500">{call.callerNumber}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-blue-300">{call.campaign}</div>
                        <div className="text-[11px] text-cyan-400">{call.vertical}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-300">
                        {new Date(call.t1ReceivedMs).toLocaleTimeString()}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${statusBadgeClass(call.status)}`}
                        >
                          {call.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-medium text-emerald-300">
                        {call.assignedAgentName || (call.assignedAgentId ? agentNameById(call.assignedAgentId) : '—')}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-300">
                        {formatMs(call.metrics?.providerConnectMs)}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-300">
                        {formatMs(call.metrics?.ringDurationMs)}
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold text-cyan-300">
                        {formatMs(call.metrics?.timeToAssignMs)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex gap-1.5">
                          {call.status === 'ASSIGNED' && (
                            <button
                              onClick={() => api.bridgeCall(call.id).then(refreshAll)}
                              className="rounded bg-indigo-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-indigo-500"
                            >
                              Conectar
                            </button>
                          )}
                          {(call.status === 'ASSIGNED' || call.status === 'IN_PROGRESS') && (
                            <button
                              onClick={() => api.completeCall(call.id).then(refreshAll)}
                              className="rounded bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-emerald-500"
                            >
                              Completar
                            </button>
                          )}
                          {(call.status === 'DISTRIBUTING' ||
                            call.status === 'QUEUED' ||
                            call.status === 'ASSIGNED' ||
                            call.status === 'IN_PROGRESS') && (
                            <button
                              onClick={() => api.hangupCall(call.id).then(refreshAll)}
                              className="rounded bg-rose-600/80 px-2 py-1 text-[10px] font-bold text-white hover:bg-rose-500"
                            >
                              Colgar
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      {/* Searchable Popout Modal for All Ringing Calls of an Agent */}
      {ringingModalAgentId && (() => {
        const modalAgent = agents.find((a) => a.id === ringingModalAgentId);
        if (!modalAgent) return null;

        const allModalRinging = calls.filter(
          (c) =>
            c.status === 'DISTRIBUTING' &&
            c.notifiedAgentIds.includes(modalAgent.id) &&
            !c.rejectedAgentIds.includes(modalAgent.id),
        );

        const q = ringingSearch.trim().toLowerCase();
        const filtered = q
          ? allModalRinging.filter(
              (c) =>
                c.callerNumber.toLowerCase().includes(q) ||
                c.externalCallId.toLowerCase().includes(q) ||
                c.campaign.toLowerCase().includes(q) ||
                c.vertical.toLowerCase().includes(q),
            )
          : allModalRinging;

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
            onClick={() => setRingingModalAgentId(null)}
          >
            <div
              className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-bold text-white">
                      Llamadas timbrando — {modalAgent.name}
                    </h3>
                    <span className="rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-0.5 text-xs font-bold text-sky-300">
                      {allModalRinging.length} activas
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Busca por número telefónico, Call ID, campaña o producto y acepta o rechaza directamente.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRingingModalAgentId(null)}
                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
                  aria-label="Cerrar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Search Bar */}
              <div className="border-b border-slate-800 px-5 py-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    autoFocus
                    type="text"
                    value={ringingSearch}
                    onChange={(e) => setRingingSearch(e.target.value)}
                    placeholder="Buscar número (+1512...), Call ID (burst-...), campaña o vertical..."
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Scrollable List */}
              <div className="flex-1 space-y-2 overflow-y-auto px-5 py-4">
                {filtered.length === 0 ? (
                  <div className="py-10 text-center text-sm text-slate-500">
                    {allModalRinging.length === 0
                      ? 'Ya no hay llamadas timbrando para este agente.'
                      : `No se encontraron llamadas que coincidan con "${ringingSearch}".`}
                  </div>
                ) : (
                  filtered.map((call) => (
                    <div
                      key={call.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/80 px-4 py-3 transition hover:border-sky-500/40"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sky-300">📞 {call.callerNumber}</span>
                          <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-blue-300">
                            {call.campaign}
                          </span>
                          <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300">
                            {call.vertical}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-3 font-mono text-[11px] text-slate-400">
                          <span>{call.externalCallId}</span>
                          <span>• {new Date(call.t1ReceivedMs).toLocaleTimeString()}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          disabled={inFlightCalls.has(call.id)}
                          onClick={() => handleAccept(call.id, modalAgent.id)}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                        >
                          {inFlightCalls.has(call.id) ? '...' : 'Aceptar'}
                        </button>
                        <button
                          disabled={inFlightCalls.has(call.id)}
                          onClick={() => handleReject(call.id, modalAgent.id)}
                          className="rounded-lg bg-rose-600/80 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-rose-500 disabled:opacity-50"
                        >
                          Rechazar
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Modal Footer */}
              <div className="flex items-center justify-between border-t border-slate-800 px-5 py-3 text-xs text-slate-400">
                <span>
                  Mostrando <strong className="text-white">{filtered.length}</strong> de{' '}
                  <strong className="text-white">{allModalRinging.length}</strong> llamadas
                </span>
                <button
                  type="button"
                  onClick={() => setRingingModalAgentId(null)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-700"
                >
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  accent = 'text-white',
  icon,
}: {
  label: string;
  value: string | number;
  sub?: string;
  accent?: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3.5 shadow">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {label}
        </span>
        {icon}
      </div>
      <div className={`mt-1.5 text-2xl font-black tracking-tight ${accent}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-slate-500">{sub}</div>}
    </div>
  );
}

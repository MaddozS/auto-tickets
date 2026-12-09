import { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  Filter,
  Inbox,
  RefreshCw,
  Settings,
  Smartphone,
} from 'lucide-react';
import type {
  AppSettingsPublic,
  Company,
  DashboardStats,
  IgnoredExample,
  RawMessage,
  SourceMapping,
  Ticket,
  WhatsAppState,
} from '../shared/types';
import { api } from './api';
import { TicketsView } from './components/TicketsView';
import { CompaniesView } from './components/CompaniesView';
import { LearningView } from './components/LearningView';
import { WhatsAppView } from './components/WhatsAppView';
import { SettingsView } from './components/SettingsView';
import { TicketDrawer } from './components/TicketDrawer';

type NavTab = 'tickets' | 'companies' | 'learning' | 'whatsapp' | 'settings';

const INITIAL_STATS: DashboardStats = {
  totalOpen: 0,
  highPriorityOpen: 0,
  bugsOpen: 0,
  soporteOpen: 0,
  mejorasOpen: 0,
  consultasOpen: 0,
  unassignedOpen: 0,
  resolvedToday: 0,
  pendingQueue: 0,
  ignoredExamplesCount: 0,
};

const INITIAL_WA: WhatsAppState = {
  status: 'disconnected',
  qrDataUrl: null,
  pairingCode: null,
  phoneNumber: null,
  userName: null,
  lastError: null,
};

export function App() {
  const [tab, setTab] = useState<NavTab>('tickets');
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [sources, setSources] = useState<SourceMapping[]>([]);
  const [messages, setMessages] = useState<RawMessage[]>([]);
  const [ignoredExamples, setIgnoredExamples] = useState<IgnoredExample[]>([]);
  const [stats, setStats] = useState<DashboardStats>(INITIAL_STATS);
  const [settings, setSettings] = useState<AppSettingsPublic | null>(null);
  const [waState, setWaState] = useState<WhatsAppState>(INITIAL_WA);
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [t, c, s, m, ex, st, cfg, wa] = await Promise.all([
        api.listTickets(),
        api.listCompanies(),
        api.listSources(),
        api.listMessages(80),
        api.listIgnoredExamples(),
        api.getStats(),
        api.getSettings(),
        api.getWhatsAppState(),
      ]);
      setTickets(t);
      setCompanies(c);
      setSources(s);
      setMessages(m);
      setIgnoredExamples(ex);
      setStats(st);
      setSettings(cfg);
      setWaState(wa);
    } catch (err) {
      console.error('Error loading dashboard data:', err);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Real-time Server-Sent Events subscription
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as { type: string; payload?: unknown };
        if (parsed.type === 'whatsapp:state' && parsed.payload) {
          setWaState(parsed.payload as WhatsAppState);
          return;
        }
        // Refresh data cleanly on ticket/company/source/message updates
        void loadAll();
      } catch {
        // ignore malformed event
      }
    };
    return () => {
      es.close();
    };
  }, [loadAll]);

  const waBadge = {
    connected: { text: 'WhatsApp conectado', dot: 'bg-emerald-500', cls: 'text-emerald-800 bg-emerald-50 border-emerald-200' },
    qr: { text: 'Escanea código QR', dot: 'bg-amber-500 animate-pulse', cls: 'text-amber-800 bg-amber-50 border-amber-200' },
    connecting: { text: 'Conectando...', dot: 'bg-blue-500 animate-pulse', cls: 'text-blue-800 bg-blue-50 border-blue-200' },
    disconnected: { text: 'Sin conectar', dot: 'bg-zinc-400', cls: 'text-zinc-600 bg-zinc-100 border-zinc-200' },
    logged_out: { text: 'Sesión cerrada', dot: 'bg-red-500', cls: 'text-red-700 bg-red-50 border-red-200' },
  }[waState.status];

  const navItems: Array<{ id: NavTab; label: string; icon: typeof Inbox; badge?: number }> = [
    { id: 'tickets', label: 'Tablero', icon: Inbox, badge: stats.totalOpen || undefined },
    { id: 'companies', label: 'Empresas y Chats', icon: Building2 },
    {
      id: 'learning',
      label: 'Filtro IA',
      icon: Filter,
      badge: stats.ignoredExamplesCount || undefined,
    },
    { id: 'whatsapp', label: 'WhatsApp (QR)', icon: Smartphone },
    { id: 'settings', label: 'Configuración', icon: Settings },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-zinc-50 text-zinc-900">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 h-16">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white font-bold text-sm shadow-2xs">
                AT
              </div>
              <div className="leading-tight">
                <h1 className="text-sm font-bold tracking-tight text-zinc-900">Auto-Tickets</h1>
                <p className="text-[11px] text-zinc-500 hidden sm:block">
                  Control de peticiones de WhatsApp
                </p>
              </div>
            </div>

            <nav className="hidden md:flex items-center gap-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setTab(item.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                      active
                        ? 'bg-zinc-900 text-white'
                        : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                    {item.badge !== undefined && (
                      <span
                        className={`ml-0.5 rounded-full px-1.5 py-0.2 text-[11px] font-semibold ${
                          active ? 'bg-white/20 text-white' : 'bg-zinc-200 text-zinc-700'
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setTab('whatsapp')}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold transition hover:opacity-85 ${waBadge.cls}`}
            >
              <span className={`h-2 w-2 rounded-full ${waBadge.dot}`} />
              <span>{waBadge.text}</span>
            </button>

            <button
              onClick={() => void loadAll()}
              title="Actualizar"
              className="rounded-lg border border-zinc-200 bg-white p-2 text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 transition"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Mobile nav */}
        <div className="flex md:hidden border-t border-zinc-100 overflow-x-auto px-3 py-1.5 gap-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
                  active ? 'bg-zinc-900 text-white' : 'text-zinc-600 hover:bg-zinc-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 sm:px-6 py-6">
        {tab === 'tickets' && (
          <TicketsView
            tickets={tickets}
            companies={companies}
            stats={stats}
            settings={settings}
            onSelectTicket={(id) => setSelectedTicketId(id)}
            onRefresh={() => void loadAll()}
            onGoToSettings={() => setTab('settings')}
          />
        )}

        {tab === 'companies' && (
          <CompaniesView
            companies={companies}
            sources={sources}
            onRefresh={() => void loadAll()}
          />
        )}

        {tab === 'learning' && (
          <LearningView
            examples={ignoredExamples}
            onRefresh={() => void loadAll()}
          />
        )}

        {tab === 'whatsapp' && (
          <WhatsAppView
            waState={waState}
            messages={messages}
            onRefresh={() => void loadAll()}
            onSelectTicket={(id) => setSelectedTicketId(id)}
          />
        )}

        {tab === 'settings' && (
          <SettingsView
            settings={settings}
            onRefresh={() => void loadAll()}
            onGoToTickets={() => setTab('tickets')}
          />
        )}
      </main>

      {/* Slide-over Ticket Detail Drawer */}
      <TicketDrawer
        ticketId={selectedTicketId}
        allTickets={tickets}
        companies={companies}
        sources={sources}
        lowConfidenceThreshold={settings?.lowConfidenceThreshold ?? 70}
        onClose={() => setSelectedTicketId(null)}
        onUpdated={() => void loadAll()}
        onSelectTicket={(id) => setSelectedTicketId(id)}
      />
    </div>
  );
}

'use client';

import { ArrowDownCircle, ArrowUpCircle, Bell, CalendarClock, ChartColumn, CheckCheck, ChevronLeft, ChevronRight, CircleCheck, KeyRound, MoreHorizontal, Settings, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { saoPauloTimeZone } from '@/lib/business-date';
import { notificationFilters, type NotificationDestination, type NotificationFeed, type NotificationFilter, type SystemNotification } from '@/lib/system-notifications';
import { requestNotification } from './notification-api';

const route = '/api/notifications';
const localDateTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: saoPauloTimeZone,
});
const icons: Record<SystemNotification['kind'], typeof CalendarClock> = {
  billing: CalendarClock, license: KeyRound, receivable: ArrowDownCircle, payable: ArrowUpCircle,
  payment: CircleCheck, summary: ChartColumn, activity: Bell,
};

export function NotificationCenter({ onNavigate, onOpenPreferences }: {
  onNavigate: (destination: NotificationDestination) => void;
  onOpenPreferences: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [filter, setFilterValue] = useState<NotificationFilter>('all');
  const [page, setPage] = useState(1);
  const [unread, setUnread] = useState<number | null>(null);
  const [feed, setFeed] = useState<NotificationFeed | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [readError, setReadError] = useState('');
  const optionsId = useId();
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let controller: AbortController | undefined;
    const view = open ? filter : 'count';
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      void requestNotification<NotificationFeed>(`${route}?v=3&view=${view}&page=${page}`, { signal }).then(data => {
        if (signal.aborted) return;
        setUnread(data.unread);
        if (open) {
          setFeed(data);
          if (page !== data.page) setPage(data.page);
        }
        setLoadError('');
      }).catch(error => {
        if (open && !signal.aborted) setLoadError(error instanceof Error ? error.message : 'Não foi possível carregar as notificações.');
      });
    };
    refresh();
    const interval = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      controller?.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [open, filter, page, revision]);

  const mark = async (key?: string) => {
    if (busy) return;
    setBusy(true);
    setReadError('');
    try {
      await requestNotification(route, { body: key ? { action: 'read', key } : { action: 'readAll' } });
      setRevision(current => current + 1);
    } catch (error) {
      setReadError(error instanceof Error ? error.message : 'Não foi possível marcar a notificação como lida.');
    } finally { setBusy(false); }
  };

  const goToPage = (next: number) => {
    if (page !== next) {
      setFeed(null);
      setPage(next);
      list.current?.scrollTo({ top: 0 });
    }
  };

  const setFilter = (next: NotificationFilter) => {
    if (next === filter) return;
    setFeed(null);
    setFilterValue(next);
    setPage(1);
    list.current?.scrollTo({ top: 0 });
  };

  const unreadLabel = unread === 1 ? '1 não lida' : `${unread} não lidas`;
  const unreadCount = unread ?? 0;
  return <Popover open={open} onOpenChange={next => {
    if (next) {
      setShowOptions(false);
      setFilterValue('all');
      setFeed(null);
      setLoadError('');
      setPage(1);
    }
    setOpen(next);
  }}>
    <PopoverTrigger render={<Button variant="outline" size="icon-lg" className="notification-bell" />}
      aria-label={unread ? `Notificações, ${unreadLabel}` : 'Notificações'}>
      <Bell aria-hidden="true" />
      {unreadCount > 0 && <span aria-hidden="true">{unreadCount > 99 ? '99+' : unreadCount}</span>}
    </PopoverTrigger>
    <PopoverContent align="end" sideOffset={8} className="notification-panel">
      <header className="notification-panel-header">
        <PopoverTitle>Notificações</PopoverTitle>
        <div className="notification-header-actions">
          <Button variant="ghost" size="icon" aria-label="Opções de notificações" title="Opções de notificações"
            aria-expanded={showOptions} aria-controls={optionsId} onClick={() => setShowOptions(current => !current)}>
            <MoreHorizontal aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Preferências de notificações" title="Preferências de notificações"
            onClick={() => { setOpen(false); onOpenPreferences(); }}><Settings aria-hidden="true" /></Button>
          <Button variant="ghost" size="icon" aria-label="Fechar notificações" title="Fechar notificações" onClick={() => setOpen(false)}><X aria-hidden="true" /></Button>
        </div>
      </header>
      <div className="notification-toolbar" id={optionsId} hidden={!showOptions}>
        <select className="notification-filters" aria-label="Filtrar notificações" value={filter} onChange={event => setFilter(event.target.value as NotificationFilter)}>
          {Object.entries(notificationFilters).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
        <Button className="notification-read-all" variant="ghost" size="sm" disabled={busy || !unread} onClick={() => void mark()}>
          <CheckCheck aria-hidden="true" /> Marcar todas como lidas
        </Button>
      </div>
      {(readError || loadError) && <div className="notification-panel-error">
        <p role="alert">{readError || loadError}</p>
        {loadError && <Button type="button" size="sm" variant="ghost" onClick={() => setRevision(current => current + 1)}>Tentar novamente</Button>}
      </div>}
      <div className="notification-list-area" ref={list} aria-busy={!feed && !loadError}>
        {!feed ? !loadError && <output className="notification-empty">Carregando notificações…</output>
          : !feed.items.length ? <div className="notification-empty">
            {filter === 'unread' ? <CheckCheck aria-hidden="true" /> : <Bell aria-hidden="true" />}
            <strong>{filter === 'unread' ? 'Nenhuma notificação não lida' : 'Nenhuma notificação nesta visualização'}</strong>
          </div>
          : <ul className="notification-list">
            {feed.items.map(item => {
              const Icon = icons[item.kind];
              return <li key={item.key} data-unread={!item.readAt} className="notification-row">
                <button type="button" className="notification-entry" onClick={() => {
                  if (!item.readAt) void mark(item.key);
                  setOpen(false);
                  onNavigate(item.destination);
                }}>
                  <span className="notification-copy">
                    <strong>
                      {!item.readAt && <span className="sr-only">Não lida. </span>}
                      <Icon className="notification-type" data-tone={item.tone} aria-hidden="true" />
                      {item.title}
                    </strong>
                    {item.description && <span>{item.description}</span>}
                    <time dateTime={item.createdAt}>{localDateTime.format(new Date(item.createdAt))}</time>
                  </span>
                </button>
                {!item.readAt && <Button variant="outline" size="sm" className="notification-mark-read" disabled={busy}
                  aria-label={'Marcar como lida · ' + item.title} onClick={() => void mark(item.key)}>Marcar como lida</Button>}
              </li>;
            })}
          </ul>}
      </div>
      {feed && feed.pages > 1 && <nav className="notification-pagination" aria-label="Páginas de notificações">
        <Button variant="ghost" size="icon" aria-label="Página anterior" disabled={feed.page <= 1} onClick={() => goToPage(feed.page - 1)}><ChevronLeft aria-hidden="true" /></Button>
        <output>Página {feed.page} de {feed.pages}</output>
        <Button variant="ghost" size="icon" aria-label="Próxima página" disabled={feed.page >= feed.pages} onClick={() => goToPage(feed.page + 1)}><ChevronRight aria-hidden="true" /></Button>
      </nav>}
    </PopoverContent>
  </Popover>;
}

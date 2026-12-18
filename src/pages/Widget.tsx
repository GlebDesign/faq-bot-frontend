import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Check, Copy, MessageSquare, Send, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { defaultWidget } from '../data';
import { useStore } from '../store';
import type { Message, WidgetConfig } from '../types';
import { Badge, Button, Field, Heading, Modal, Panel, Select } from '../ui';
import { demoAnswer } from './Testing';
import { useSession } from '../auth/AuthProvider';
import { useWidgetSettings } from '../hooks/useWidgetSettings';
import { WidgetLauncher } from '../components/WidgetLauncher';
import { widgetEmbedCode } from '../widgetInstall';
import { isLiveCabinet } from '../features';
import { readWidgetPreview, widgetPreviewKey, writeWidgetPreview } from '../widget-preview';
export function WidgetPreview({ config, live = false }: { config: WidgetConfig; live?: boolean }) {
  const { id } = useParams();
  const storageKey = `faq-visitor-${id}`;
  const [messages, setMessages] = useState<Message[]>(() => {
    if (!live) return [];
    try {
      return JSON.parse(sessionStorage.getItem(storageKey) || '[]');
    } catch {
      return [];
    }
  });
  const [contact, setContact] = useState(false);
  const [sent, setSent] = useState(false);
  const { update } = useStore();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
    if (live) sessionStorage.setItem(storageKey, JSON.stringify(messages));
  }, [messages, live, storageKey]);
  const style = {
    '--widget-accent': config.color,
    '--widget-bg': config.background,
    '--widget-message': config.messageColor,
    '--widget-text': config.textColor,
    '--widget-radius': `${config.radius}px`,
    fontFamily: config.font === 'system' ? 'system-ui, sans-serif' : config.font,
    '--widget-font-size': config.fontSize ? `${config.fontSize}px` : undefined,
  } as CSSProperties;
  return (
    <div className="widget" style={style}>
      <div className="widget__header">
        {config.avatar ? <img src={config.avatar} alt="" /> : <MessageSquare size={20} />}
        <span>{config.name}</span>
        <Badge good>Онлайн</Badge>
      </div>
      <div className="widget__messages" aria-live="polite">
        <div className="widget__bubble">{config.greeting}</div>
        {messages.map((m) => (
          <div
            key={m.id}
            className={`widget__bubble ${m.role === 'visitor' ? 'widget__bubble--visitor' : ''}`}
          >
            {m.text}
            {m.role === 'bot' && (
              <div className="layout-row feedback">
                {(['up', 'down'] as const).map((v) => (
                  <button
                    key={v}
                    className={`icon-button ${m.feedback === v ? 'text text--accent' : ''}`}
                    aria-label={v === 'up' ? 'Помогло' : 'Не помогло'}
                    onClick={() =>
                      setMessages((p) => p.map((x) => (x.id === m.id ? { ...x, feedback: v } : x)))
                    }
                  >
                    {v === 'up' ? <ThumbsUp size={13} /> : <ThumbsDown size={13} />}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {live && messages.some((m) => m.role === 'bot' && !m.source) && !contact && !sent && (
          <button className="text-link text text--small" onClick={() => setContact(true)}>
            Связаться со специалистом
          </button>
        )}
        {contact && (
          <form
            className="widget__contact"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              update((d) => {
                d.conversations.push({
                  id: crypto.randomUUID(),
                  projectId: id || 'acme',
                  question: 'Заявка на связь',
                  time: 'Сейчас',
                  answered: false,
                  messages: [
                    ...messages,
                    {
                      id: crypto.randomUUID(),
                      role: 'visitor',
                      text: `Прошу связаться: ${f.get('name')}, ${f.get('email')}`,
                    },
                  ],
                });
              });
              setSent(true);
              setContact(false);
            }}
          >
            <Field label="Ваше имя" name="name" required />
            <Field label="Почта для связи" name="email" type="email" required />
            <Button>Оставить заявку</Button>
          </form>
        )}
        {sent && (
          <p className="text text--positive text--small">
            Заявка передана компании. Мы свяжемся с вами.
          </p>
        )}
        <div ref={end} />
      </div>
      <form
        className="widget__composer"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const q = String(new FormData(form).get('message')).trim();
          if (!q) return;
          const answer = demoAnswer(q);
          setMessages((p) => [
            ...p,
            { id: crypto.randomUUID(), role: 'visitor', text: q },
            { id: crypto.randomUUID(), role: 'bot', ...answer },
          ]);
          form.reset();
        }}
      >
        <input
          name="message"
          aria-label="Сообщение в виджете"
          placeholder={config.placeholder}
          required
        />
        <button type="submit" aria-label="Отправить сообщение">
          <Send size={17} />
        </button>
      </form>
    </div>
  );
}
export function WidgetPage() {
  const { id } = useParams();
  const { user } = useSession();
  return <WidgetEditor key={`${user?.accountId}:${user?.id}:${id}`} />;
}
function WidgetEditor() {
  const { id } = useParams();
  const { toast, db: projectsDb } = useStore();
  const { remote, config, setConfig, status, error, conflict, busy, pending, run, reload } =
    useWidgetSettings(id!);
  const [confirmation, setConfirmation] = useState<'reset' | 'reload' | null>(null);
  const [tab, setTab] = useState('code');
  const fileRef = useRef<HTMLInputElement>(null);
  const previewToken = useRef(crypto.randomUUID()).current;
  const [previewActive, setPreviewActive] = useState(false);
  useEffect(() => {
    if (!previewActive || !id) return;
    try {
      writeWidgetPreview(previewToken, id, config);
    } catch {
      /* The next explicit preview action reports storage errors. */
    }
  }, [config, id, previewActive, previewToken]);
  const change = <K extends keyof WidgetConfig>(k: K, v: WidgetConfig[K]) =>
    setConfig((c) => ({ ...c, [k]: v }));
  const project = projectsDb.projects.find((project) => project.id === id);
  const publicId = remote ? project?.publicId : id;
  const canInstall = !remote || project?.status === 'published';
  let code = '';
  let codeError = '';
  try {
    if (publicId && canInstall)
      code = widgetEmbedCode(publicId, import.meta.env.VITE_WIDGET_ORIGIN || location.origin);
  } catch (failure) {
    codeError = failure instanceof Error ? failure.message : 'Код подключения недоступен.';
  }

  const copy = async () => {
    try {
      if (!code) {
        toast('Код подключения пока недоступен.');
        return;
      }
      await navigator.clipboard.writeText(code);
      toast('Код скопирован');
    } catch {
      toast('Не удалось скопировать. Выделите код вручную.');
    }
  };
  if (status !== 'ready')
    return (
      <div className="empty">
        <h1>
          {status === 'loading' ? 'Загружаем настройки виджета' : 'Не удалось загрузить настройки'}
        </h1>
        {status === 'loading' ? (
          <p role="status">Подождите немного…</p>
        ) : (
          <>
            <p role="alert">{error}</p>
            <Button onClick={reload}>Повторить загрузку</Button>
          </>
        )}
      </div>
    );
  return (
    <>
      <Heading
        title="Виджет и подключение"
        sub="Настройте внешний вид и выберите способ подключения к сайту"
      />
      <div className="widget-settings">
        <Panel>
          <h3>Настройки виджета</h3>
          <p className="text text--small text--muted">
            Изменения сразу отображаются в предпросмотре
          </p>
          <form
            id="widget-settings-form"
            onSubmit={(event) => {
              event.preventDefault();
              void run('save');
            }}
          >
            <fieldset
              disabled={busy || !!pending}
              className="layout-grid layout-grid--two widget-settings__fields"
            >
              <div>
                <h4>Содержание</h4>
                {!remote && (
                  <div className="layout-row">
                    <span className="avatar">
                      {config.avatar ? (
                        <img className="avatar__image" src={config.avatar} alt="Аватар бота" />
                      ) : (
                        'A'
                      )}
                    </span>
                    {!remote && (
                      <button
                        type="button"
                        className="text-link"
                        onClick={() => fileRef.current?.click()}
                      >
                        Заменить аватар
                      </button>
                    )}
                    {!remote && (
                      <input
                        ref={fileRef}
                        className="sr-only"
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          if (f.size > 1024 * 1024) {
                            toast('Выберите изображение до 1 МБ');
                            return;
                          }
                          const reader = new FileReader();
                          reader.onload = () => change('avatar', String(reader.result));
                          reader.readAsDataURL(f);
                        }}
                      />
                    )}
                  </div>
                )}
                <Field
                  label="Название бота"
                  required={remote}
                  maxLength={remote ? 100 : undefined}
                  value={config.name}
                  onChange={(e) => change('name', e.target.value)}
                />
                <Field
                  label="Приветственное сообщение"
                  required={remote}
                  maxLength={remote ? 500 : undefined}
                  value={config.greeting}
                  onChange={(e) => change('greeting', e.target.value)}
                />
                <Field
                  label="Placeholder поля ввода"
                  required={remote}
                  maxLength={remote ? 100 : undefined}
                  value={config.placeholder}
                  onChange={(e) => change('placeholder', e.target.value)}
                />
                <label className="field">
                  <span>Иконка кнопки</span>
                  <Select
                    aria-label="Иконка кнопки"
                    disabled={busy || !!pending}
                    value={config.icon}
                    onValueChange={(value) => change('icon', value)}
                  >
                    <option value="chat">Чат</option>
                    <option value="help">Вопрос</option>
                    {remote && <option value="message">Сообщение</option>}
                  </Select>
                </label>
                {remote ? (
                  <Field
                    label="Подпись на кнопке"
                    required
                    maxLength={40}
                    value={config.buttonLabel ?? ''}
                    onChange={(event) => change('buttonLabel', event.target.value)}
                  />
                ) : (
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={config.showLabel}
                      onChange={(e) => change('showLabel', e.target.checked)}
                    />
                    Показать подпись на кнопке
                  </label>
                )}
              </div>
              <div>
                <h4>Оформление</h4>
                <div className="layout-grid layout-grid--two widget-settings__colors">
                  {(
                    [
                      ['color', 'Основной цвет'],
                      ['background', 'Фон'],
                      ['messageColor', 'Сообщения'],
                      ['textColor', 'Текст'],
                    ] as const
                  ).map(([key, label]) => (
                    <label className="field" key={key}>
                      <span>{label}</span>
                      <div className="color-field">
                        <input
                          aria-label={label}
                          type="color"
                          value={config[key]}
                          onChange={(e) => change(key, e.target.value)}
                        />
                        <span>{config[key].toUpperCase()}</span>
                      </div>
                    </label>
                  ))}
                </div>
                <label className="field">
                  <span>Шрифт</span>
                  <Select
                    aria-label="Шрифт"
                    disabled={busy || !!pending}
                    value={config.font}
                    onValueChange={(value) => change('font', value)}
                  >
                    {(remote
                      ? [
                          ['system', 'Системный'],
                          ['Arial', 'Arial'],
                          ['Verdana', 'Verdana'],
                        ]
                      : [
                          ['Manrope', 'Manrope'],
                          ['Arial', 'Arial'],
                          ['Georgia', 'Georgia'],
                        ]
                    ).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </label>
                {remote && (
                  <Field
                    label="Размер шрифта, px"
                    type="number"
                    required
                    min={12}
                    max={24}
                    step={1}
                    value={config.fontSize ?? 16}
                    onChange={(event) => change('fontSize', Number(event.target.value))}
                  />
                )}
                <label className="field">
                  <span>Закругление · {config.radius} px</span>
                  <input
                    type="range"
                    min="0"
                    max={remote ? 32 : 24}
                    value={config.radius}
                    style={
                      {
                        '--range-progress': `${(config.radius / (remote ? 32 : 24)) * 100}%`,
                      } as CSSProperties
                    }
                    onChange={(e) => change('radius', Number(e.target.value))}
                  />
                </label>
                <label className="field">
                  <span>Форма кнопки открытия</span>
                  <Select
                    aria-label="Форма кнопки открытия"
                    disabled={busy || !!pending}
                    value={config.shape}
                    onValueChange={(value) => change('shape', value)}
                  >
                    <option value="round">Круглая</option>
                    <option value="square">Квадратная</option>
                    {remote && <option value="rounded">Скруглённая</option>}
                  </Select>
                </label>
                <label className="field">
                  <span>Положение</span>
                  <Select
                    aria-label="Положение"
                    disabled={busy || !!pending}
                    value={config.position}
                    onValueChange={(value) => change('position', value)}
                  >
                    <option value="right">Справа снизу</option>
                    <option value="left">Слева снизу</option>
                  </Select>
                </label>
                <Field
                  label={remote ? 'Отступ по горизонтали, px' : 'Отступ от края, px'}
                  type="number"
                  required={remote}
                  min={remote ? 0 : 8}
                  max={remote ? 64 : 80}
                  step={1}
                  value={config.offset}
                  onChange={(e) => change('offset', Number(e.target.value))}
                />
                {remote && (
                  <Field
                    label="Отступ по вертикали, px"
                    type="number"
                    required
                    min={0}
                    max={64}
                    step={1}
                    value={config.offsetY ?? config.offset}
                    onChange={(event) => change('offsetY', Number(event.target.value))}
                  />
                )}
              </div>
            </fieldset>
          </form>
        </Panel>
        <div className="layout-stack">
          <Panel>
            <h3>Предпросмотр</h3>
            <p className="text text--small text--muted">Так виджет будет выглядеть на сайте</p>
            <div className="widget-settings__preview">
              <WidgetPreview config={config} />
              <div
                style={{
                  display: 'flex',
                  justifyContent: config.position === 'right' ? 'flex-end' : 'flex-start',
                  padding: `12px ${config.offset}px 0`,
                }}
              >
                <WidgetLauncher config={config} />
              </div>
            </div>
          </Panel>
          <Panel>
            <h3>Подключение</h3>
            {!isLiveCabinet && (
              <div className="filter-pills">
                <button
                  className={
                    tab === 'code'
                      ? 'filter-pills__button filter-pills__button--selected'
                      : 'filter-pills__button'
                  }
                  onClick={() => setTab('code')}
                >
                  Код на сайт
                </button>
                <button
                  className={
                    tab === 'partner'
                      ? 'filter-pills__button filter-pills__button--selected'
                      : 'filter-pills__button'
                  }
                  onClick={() => setTab('partner')}
                >
                  API партнёра
                </button>
              </div>
            )}
            {tab === 'code' || isLiveCabinet ? (
              <>
                {!canInstall && (
                  <p>
                    Проект ещё не опубликован. Сохраните настройки и нажмите «Опубликовать бота».
                    После публикации станут доступны тестовый чат и код подключения.
                  </p>
                )}
                {codeError && <p role="alert">{codeError}</p>}
                {code && <pre className="code">{code}</pre>}
                <Button
                  variant="secondary"
                  className="button--full"
                  onClick={copy}
                  disabled={!code}
                >
                  <Copy size={16} />
                  Скопировать
                </Button>
                {code && (
                  <details>
                    <summary>Как установить на сайт</summary>
                    <p className="text text--small text--muted">
                      Вставьте код перед закрывающим тегом &lt;/body&gt;. В Тильде подойдёт блок
                      T123 или HEAD с атрибутом defer. Сохраните изменения и заново опубликуйте
                      страницу.
                    </p>
                    <p className="text text--small text--muted">
                      Для опубликованного сайта адрес виджета должен быть доступен по HTTPS.
                      Локальный адрес подходит для проверки на этом компьютере.
                    </p>
                  </details>
                )}
              </>
            ) : (
              <>
                <p className="text text--small text--muted">
                  Запросы из собственного виджета проходят через сервер партнёра.
                </p>
                <Link className="text-link" to="/app/partner">
                  Пример интеграции →
                </Link>
              </>
            )}
            {error && (
              <p className="text text--error" role="alert">
                {error}
              </p>
            )}
            {conflict && (
              <Button
                className="button--full"
                variant="secondary"
                onClick={() => setConfirmation('reload')}
              >
                Загрузить актуальные настройки
              </Button>
            )}
            <Button
              className="button--full"
              type="submit"
              form="widget-settings-form"
              disabled={busy || conflict}
            >
              <Check size={16} />
              {busy
                ? 'Сохраняем…'
                : pending
                  ? pending.operation === 'reset'
                    ? 'Повторить сброс'
                    : 'Повторить сохранение'
                  : remote
                    ? 'Сохранить настройки'
                    : 'Завершить настройку'}
            </Button>
            <Button
              className="button--full"
              variant="secondary"
              disabled={busy || !!pending || conflict}
              onClick={() => setConfirmation('reset')}
            >
              Сбросить настройки
            </Button>
            <Link
              className="button button--secondary button--full"
              to={`/widget-demo/${id}?preview=${previewToken}`}
              target="_blank"
              rel="noopener"
              onClick={(event) => {
                try {
                  writeWidgetPreview(previewToken, id!, config);
                  setPreviewActive(true);
                } catch {
                  event.preventDefault();
                  toast('Не удалось открыть предпросмотр. Освободите память браузера.');
                }
              }}
            >
              Открыть внешний виджет
            </Link>
          </Panel>
        </div>
      </div>
      {confirmation && (
        <Modal
          title={confirmation === 'reset' ? 'Сбросить настройки?' : 'Загрузить настройки сервера?'}
          onClose={() => setConfirmation(null)}
        >
          <p>Несохранённые изменения в форме будут заменены.</p>
          <div className="layout-row">
            <Button
              onClick={() => {
                const action = confirmation;
                setConfirmation(null);
                if (action === 'reset') void run('reset');
                else reload();
              }}
            >
              Подтвердить
            </Button>
            <Button variant="secondary" onClick={() => setConfirmation(null)}>
              Отмена
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
export function WidgetDemo() {
  const { id } = useParams();
  const { db } = useStore();
  const route = useLocation();
  const previewToken = new URLSearchParams(route.search).get('preview');
  const [snapshot, setSnapshot] = useState<WidgetConfig | null>(() =>
    previewToken ? readWidgetPreview(previewToken, id!) : null,
  );
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (previewToken && (event.key === widgetPreviewKey(previewToken) || event.key === null))
        setSnapshot(readWidgetPreview(previewToken, id!));
    };
    setSnapshot(previewToken ? readWidgetPreview(previewToken, id!) : null);
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [previewToken, id]);
  const config = snapshot || db.widgets[id!] || defaultWidget;
  const embedded = new URLSearchParams(location.search).has('embed');
  const [open, setOpen] = useState(embedded);
  useEffect(() => {
    if (!embedded) return;
    const parentOrigin = new URLSearchParams(location.search).get('parentOrigin');
    if (!parentOrigin) return;
    try {
      if (new URL(parentOrigin).origin !== parentOrigin) return;
      window.parent.postMessage({ type: 'faq:ready', agent: id }, parentOrigin);
    } catch {
      /* Invalid parent origin is ignored. */
    }
  }, [embedded, id]);
  if (previewToken && !snapshot)
    return (
      <div className="empty">
        <h1>Предпросмотр недоступен</h1>
        <p>Откройте его заново из настроек виджета.</p>
        <Link to="/app">Вернуться в кабинет</Link>
      </div>
    );
  return (
    <div className={embedded ? 'widget-demo widget-demo--embedded' : 'widget-demo'}>
      {!embedded && (
        <>
          <BrandDemo />
          <h1>Пример сайта клиента</h1>
          <p className="text text--muted">Проверьте виджет перед подключением к сайту</p>
          <Link to="/app">Вернуться в кабинет</Link>
        </>
      )}
      {open ? (
        <div
          className="widget-demo__window"
          style={{
            [config.position === 'right' ? 'right' : 'left']: embedded ? 0 : config.offset,
            bottom: embedded ? 0 : (config.offsetY ?? config.offset),
            maxWidth: embedded ? '100%' : `calc(100vw - ${2 * config.offset}px)`,
          }}
        >
          <button
            className="widget-demo__close"
            aria-label="Закрыть виджет"
            onClick={() => {
              if (embedded) {
                const origin = new URLSearchParams(location.search).get('parentOrigin');
                if (origin) window.parent.postMessage({ type: 'faq:close', agent: id }, origin);
              } else setOpen(false);
            }}
          >
            <X size={18} />
          </button>
          <WidgetPreview config={config} live />
        </div>
      ) : (
        <WidgetLauncher config={config} floating onClick={() => setOpen(true)} />
      )}
    </div>
  );
}
function BrandDemo() {
  return <div className="text text--eyebrow">FAQ BOT</div>;
}

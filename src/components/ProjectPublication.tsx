import { useEffect, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { ApiError } from '../api';
import { publicationErrorMessage } from '../api/agents';
import type { PublishAgentInput } from '../api/contracts';
import { operationKey } from '../api/cabinet';
import { useRetry } from '../api/retry';
import { useSession } from '../auth/AuthProvider';
import { useStore } from '../store';
import { Button } from '../ui';
import { widgetPublicLink } from '../widgetInstall';

type PublicationAttempt = { key: string; input: PublishAgentInput };
export function ProjectPublication({ id }: { id: string }) {
  const { db, loadProject, publishProject, toast } = useStore();
  const { user } = useSession();
  const project = db.projects.find((item) => item.id === id);
  const [pending, savePending] = useRetry<PublicationAttempt>(
    `faq-publish:${user?.accountId}:${user?.id}:${id}`,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const published = project?.status === 'published';
  const canManage = user?.role === 'owner' || user?.role === 'admin';
  let link = '';
  let linkError = '';
  if (published) {
    try {
      if (!project.publicId)
        throw Error('Сервер не вернул публичный идентификатор бота. Обновите данные.');
      link = widgetPublicLink(
        project.publicId,
        import.meta.env.VITE_WIDGET_ORIGIN || location.origin,
      );
    } catch (failure) {
      linkError = failure instanceof Error ? failure.message : 'Ссылка на виджет недоступна.';
    }
  }
  // A reload after a lost response may already confirm the exact requested publication.
  useEffect(() => {
    if (
      pending &&
      published &&
      project?.activeKnowledgeRevision === pending.input?.knowledge_revision &&
      project?.publishedConfigRevision === pending.input?.config_revision &&
      project?.publicSourcesEnabled === pending.input?.public_sources_enabled
    )
      savePending(undefined, pending.key);
  }, [pending, published, project, savePending]);

  async function publish() {
    if (lock.current || !canManage) return;
    lock.current = true;
    setBusy(true);
    setError('');
    let action = pending;
    try {
      if (!action) {
        const fresh = await loadProject(id);
        if (!mounted.current) return;
        if (
          !Number.isSafeInteger(fresh.knowledgeRevision) ||
          !Number.isSafeInteger(fresh.configRevision)
        )
          throw new ApiError(
            400,
            'Не удалось определить версии материалов и настроек. Обновите данные проекта.',
          );
        if (fresh.knowledgeRevision! < 1)
          throw new ApiError(
            400,
            'Сначала добавьте материалы в базу знаний и дождитесь обработки.',
          );
        action = {
          key: operationKey(),
          input: {
            knowledge_revision: fresh.knowledgeRevision!,
            config_revision: fresh.configRevision!,
            public_sources_enabled: true,
          },
        };
        savePending(action);
      }
      const result = await publishProject(id, action.input, action.key);
      if (!mounted.current) return;
      savePending(undefined, action.key);
      if (result.status !== 'published')
        throw new ApiError(409, 'Статус проекта изменился. Обновите данные.');
      toast('Бот опубликован');
    } catch (failure) {
      if (!mounted.current) return;
      // A transport/server error has an uncertain outcome. Preserve its exact key and body.
      if (
        failure instanceof ApiError &&
        [400, 401, 403, 404, 409, 412, 422, 429].includes(failure.status)
      ) {
        if (action) savePending(undefined, action.key);
        if ([409, 412].includes(failure.status)) void loadProject(id).catch(() => undefined);
      }
      setError(publicationErrorMessage(failure));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function refresh() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await loadProject(id);
      if (!mounted.current) return;
      setError('');
    } catch (failure) {
      if (mounted.current) setError(publicationErrorMessage(failure));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <section className="project-publication" aria-label="Публикация бота" aria-busy={busy}>
      <div className="layout-row layout-row--between project-publication__row">
        <p className="text text--small text--muted">
          {published
            ? 'Бот опубликован. Тестовый чат и публичный виджет доступны.'
            : 'Бот ещё не опубликован. Для проверки ответов дождитесь обработки материалов и опубликуйте бота.'}
        </p>
        {canManage && (
          <Button type="button" disabled={busy} onClick={() => void publish()}>
            {busy
              ? 'Подождите…'
              : pending
                ? 'Повторить публикацию'
                : published
                  ? 'Обновить публикацию'
                  : 'Опубликовать бота'}
          </Button>
        )}
      </div>
      {!canManage && !published && <p>Попросите владельца или администратора опубликовать бота.</p>}
      {link && (
        <div className="project-publication__link">
          <label className="field project-publication__field">
            <span>Ссылка на публичный виджет</span>
            <input readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
          </label>
          <Button
            variant="secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                toast('Ссылка скопирована');
              } catch {
                setError('Не удалось скопировать ссылку. Выделите её в поле и скопируйте вручную.');
              }
            }}
          >
            <Copy size={16} />
            Скопировать ссылку
          </Button>
          <a className="text-link" href={link} target="_blank" rel="noopener noreferrer">
            Открыть виджет
          </a>
        </div>
      )}
      {(error || linkError) && (
        <p className="text text--error" role="alert">
          {error || linkError}
        </p>
      )}
      {(error || linkError) && (
        <Button variant="secondary" disabled={busy} onClick={() => void refresh()}>
          Обновить данные
        </Button>
      )}
    </section>
  );
}

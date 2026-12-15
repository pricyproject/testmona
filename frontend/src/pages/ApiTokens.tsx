import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Ban, Check, Copy, KeyRound, Loader2, Plus, RefreshCw, Search, ShieldCheck } from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

import { apiTokensAPI, getApiErrorMessage } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { usePermissions } from '@/hooks/usePermissions';
import { copyToClipboard } from '@/utils/clipboard';
import { parseServerDate } from '@/utils/datetime';

interface TokenRow {
  id: number;
  name: string;
  prefix: string;
  last_used_at?: string | null;
  expires_at?: string | null;
  revoked_at?: string | null;
  created_at: string;
}

export function ApiTokens({ embedded = false }: { embedded?: boolean } = {}) {
  const { t, language } = useTranslation();
  const { formatDateTime } = useDateFormat();
  // Unparseable dates render as '-' rather than masquerading as the column's
  // fallback (e.g. an invalid expires_at must not read as "never expires").
  const formatWhen = (value?: string | null, fallback = '-'): string =>
    value ? formatDateTime(value) || '-' : fallback;
  const isExpiredToken = (row: TokenRow): boolean => {
    const expires = parseServerDate(row.expires_at);
    return expires !== null && expires.getTime() <= Date.now();
  };
  const { toast } = useToast();
  const { canWrite } = usePermissions();
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newExpires, setNewExpires] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [hasCopiedSecret, setHasCopiedSecret] = useState(false);
  const [secretCloseWarning, setSecretCloseWarning] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [expiryInvalid, setExpiryInvalid] = useState(false);
  const [formCloseWarning, setFormCloseWarning] = useState(false);
  const copyButtonRef = useRef<HTMLButtonElement>(null);

  const [revokeTarget, setRevokeTarget] = useState<TokenRow | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const creatingRef = useRef(false);

  const load = async (signal?: AbortSignal) => {
    setIsLoading(true);
    setError(null);
    try {
      const rows = await apiTokensAPI.list(signal);
      if (signal?.aborted) return;
      setTokens(Array.isArray(rows) ? rows : []);
    } catch (err) {
      if (signal?.aborted || (err as { code?: string })?.code === 'ERR_CANCELED') return;
      setError(getApiErrorMessage(err, t('failedToLoadApiTokens')));
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
    // Re-run on language change so entries re-render with fresh strings/dates.
  }, [language]);

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name) {
      toast({
        title: t('error'),
        description: t('apiTokenNameRequired'),
        variant: 'destructive',
      });
      return;
    }
    if (creatingRef.current) return;
    let expiresIso: string | null = null;
    if (newExpires) {
      const expiresDate = new Date(newExpires);
      if (Number.isNaN(expiresDate.getTime()) || expiresDate.getTime() <= Date.now()) {
        setExpiryInvalid(true);
        return;
      }
      expiresIso = expiresDate.toISOString();
    }
    setExpiryInvalid(false);
    setFormCloseWarning(false);
    creatingRef.current = true;
    setIsCreating(true);
    try {
      const created = await apiTokensAPI.create({ name, expires_at: expiresIso });
      if (!created?.token) {
        // The token may exist server-side; resync so its prefix row shows.
        toast({ title: t('error'), description: t('failedToCreateApiToken'), variant: 'destructive' });
        void load();
        return;
      }
      setCreatedToken(created.token);
      setHasCopiedSecret(false);
      setSecretCloseWarning(false);
      setTokens((prev) => [
        {
          id: created.id,
          name: created.name,
          prefix: created.prefix,
          last_used_at: created.last_used_at,
          expires_at: created.expires_at,
          revoked_at: created.revoked_at,
          created_at: created.created_at,
        },
        ...prev,
      ]);
      setNewName('');
      setNewExpires('');
    } catch (err) {
      toast({
        title: t('error'),
        description: getApiErrorMessage(err, t('failedToCreateApiToken')),
        variant: 'destructive',
      });
    } finally {
      creatingRef.current = false;
      setIsCreating(false);
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setIsRevoking(true);
    try {
      await apiTokensAPI.revoke(revokeTarget.id);
      setTokens((prev) => prev.filter((t) => t.id !== revokeTarget.id));
      toast({ title: t('success'), description: t('apiTokenRevoked') });
      setRevokeTarget(null);
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 404) {
        // Already revoked elsewhere (e.g. another tab): sync instead of trapping.
        setTokens((prev) => prev.filter((row) => row.id !== revokeTarget.id));
        setRevokeTarget(null);
        toast({ title: t('success'), description: t('apiTokenAlreadyRevoked') });
      } else if (status === 401 || status === 403) {
        setRevokeTarget(null);
        void load();
        toast({
          title: t('error'),
          description: getApiErrorMessage(err, t('failedToRevokeApiToken')),
          variant: 'destructive',
        });
      } else {
        toast({
          title: t('error'),
          description: getApiErrorMessage(err, t('failedToRevokeApiToken')),
          variant: 'destructive',
        });
      }
    } finally {
      setIsRevoking(false);
    }
  };

  const closeCreate = (force = false) => {
    // Never silently discard a just-created secret the user has not copied,
    // and never close underneath an in-flight creation request.
    if (!force && isCreating) return;
    if (!force && createdToken && !hasCopiedSecret) {
      setSecretCloseWarning(true);
      return;
    }
    if (!force && !createdToken && (newName.trim() || newExpires)) {
      setFormCloseWarning(true);
      return;
    }
    setCreateOpen(false);
    setCreatedToken(null);
    setHasCopiedSecret(false);
    setSecretCloseWarning(false);
    setFormCloseWarning(false);
    setNameTouched(false);
    setExpiryInvalid(false);
    setNewName('');
    setNewExpires('');
  };

  useEffect(() => {
    if (createdToken) copyButtonRef.current?.focus();
  }, [createdToken]);

  const copyToken = async () => {
    if (!createdToken) return;
    // copyToClipboard falls back to a textarea on non-secure origins where
    // navigator.clipboard is undefined (plain-http LAN deployments).
    if (await copyToClipboard(createdToken)) {
      setHasCopiedSecret(true);
      setSecretCloseWarning(false);
      toast({ title: t('copied'), description: t('apiTokenCopied') });
    } else {
      toast({ title: t('error'), description: t('failedToCopy'), variant: 'destructive' });
    }
  };

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const displayedTokens = normalizedSearch
    ? tokens.filter(
        (row) =>
          row.name.toLowerCase().includes(normalizedSearch) ||
          row.prefix.toLowerCase().includes(normalizedSearch),
      )
    : tokens;

  const showNameError = nameTouched && !newName.trim();
  const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const expiryMin = (() => {
    const now = new Date();
    now.setSeconds(0, 0);
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
    return local.toISOString().slice(0, 16);
  })();

  return (
    <div className={embedded ? 'space-y-6' : 'p-6 space-y-6'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!embedded && (
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">{t('apiTokens')}</h1>
            <p className="text-sm text-muted-foreground">{t('apiTokensSubtitle')}</p>
          </div>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" onClick={() => void load()} disabled={isLoading} className="gap-2 whitespace-nowrap">
            <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
            {t('refresh')}
          </Button>
          {canWrite && (
            <Button onClick={() => setCreateOpen(true)} className="gap-2 whitespace-nowrap">
              <Plus className="h-4 w-4" />
              {t('createApiToken')}
            </Button>
          )}
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base flex items-center gap-2">
            <KeyRound className="h-4 w-4" />
            {t('yourTokens')}
          </CardTitle>
          {tokens.length > 0 && (
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground rtl:left-auto rtl:right-2.5" />
              <Input
                id="api-token-search"
                aria-label={t('search')}
                placeholder={t('apiTokenSearchPlaceholder')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8 rtl:pl-3 rtl:pr-8"
              />
            </div>
          )}
        </CardHeader>
        <CardContent className="p-0" aria-busy={isLoading}>
          {error ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 p-6 text-sm text-destructive">
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {error}
              </span>
              <Button size="sm" variant="outline" onClick={() => void load()} disabled={isLoading} className="gap-2">
                <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
                {t('retry')}
              </Button>
            </div>
          ) : isLoading ? (
            <div className="p-6 text-sm text-muted-foreground flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('loading')}
            </div>
          ) : tokens.length === 0 ? (
            <div className="p-6 text-sm text-muted-foreground text-center">
              {canWrite ? t('noApiTokensYet') : t('apiTokenViewerEmpty')}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('name')}</TableHead>
                  <TableHead>{t('apiTokenPrefix')}</TableHead>
                  <TableHead>{t('apiTokenLastUsed')}</TableHead>
                  <TableHead>{t('apiTokenExpires')}</TableHead>
                  <TableHead>{t('apiTokenStatus')}</TableHead>
                  <TableHead>{t('created')}</TableHead>
                  {canWrite && <TableHead className="text-end">{t('actions')}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayedTokens.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-medium [overflow-wrap:anywhere]" title={row.name}>{row.name}</TableCell>
                    <TableCell>
                      <code dir="ltr" className="rounded bg-muted px-1.5 py-0.5 text-xs">{row.prefix}</code>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatWhen(row.last_used_at, t('apiTokenNeverUsed'))}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatWhen(row.expires_at, t('apiTokenNoExpiry'))}</TableCell>
                    <TableCell>
                      {isExpiredToken(row) ? (
                        <Badge variant="destructive">{t('apiTokenExpired')}</Badge>
                      ) : (
                        <Badge variant="secondary">{t('apiTokenActive')}</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatWhen(row.created_at)}</TableCell>
                    {canWrite && (
                      <TableCell className="text-end">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:text-destructive"
                          aria-label={t('revokeApiToken')}
                          title={t('revokeApiToken')}
                          onClick={() => setRevokeTarget(row)}
                        >
                          <Ban className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
                {displayedTokens.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={canWrite ? 7 : 6} className="text-center text-sm text-muted-foreground">
                      {t('apiTokenNoMatches')}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!open) closeCreate();
          else setCreateOpen(true);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{createdToken ? t('apiTokenCreated') : t('createApiToken')}</DialogTitle>
            <DialogDescription>
              {createdToken ? t('apiTokenShownOnceDescription') : t('createApiTokenDescription')}
            </DialogDescription>
          </DialogHeader>

          {createdToken ? (
            <div className="space-y-4 py-2">
              <Alert>
                <ShieldCheck className="h-4 w-4" />
                <AlertTitle>{t('apiTokenSecretWarningTitle')}</AlertTitle>
                <AlertDescription>{t('apiTokenSecretWarning')}</AlertDescription>
              </Alert>
              {secretCloseWarning && (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('apiTokenNotCopiedTitle')}</AlertTitle>
                  <AlertDescription>{t('apiTokenNotCopiedBody')}</AlertDescription>
                </Alert>
              )}
              <div className="rounded-lg border bg-muted p-3">
                <code
                  dir="ltr"
                  className="cursor-text select-all break-all font-mono text-sm"
                  onClick={(e) => {
                    const selection = window.getSelection();
                    const range = document.createRange();
                    range.selectNodeContents(e.currentTarget);
                    selection?.removeAllRanges();
                    selection?.addRange(range);
                  }}
                >
                  {createdToken}
                </code>
              </div>
              <div className="flex flex-wrap gap-2 justify-end">
                {secretCloseWarning && (
                  <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => closeCreate(true)}>
                    {t('closeWithoutCopying')}
                  </Button>
                )}
                <Button ref={copyButtonRef} variant="outline" onClick={copyToken} className="gap-2">
                  {hasCopiedSecret ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {hasCopiedSecret ? t('copied') : t('copy')}
                </Button>
                <Button onClick={() => closeCreate()}>{t('done')}</Button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!isCreating) void handleCreate();
              }}
            >
              <div className="space-y-4 py-2">
                {formCloseWarning && (
                  <Alert variant="destructive">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>{t('apiTokenDiscardTitle')}</AlertTitle>
                    <AlertDescription>
                      {t('apiTokenDiscardBody')}
                      <span className="mt-2 flex flex-wrap justify-end gap-2">
                        <Button type="button" size="sm" variant="outline" onClick={() => setFormCloseWarning(false)}>
                          {t('keepEditing')}
                        </Button>
                        <Button type="button" size="sm" variant="outline" className="text-destructive hover:text-destructive" onClick={() => closeCreate(true)}>
                          {t('discardForm')}
                        </Button>
                      </span>
                    </AlertDescription>
                  </Alert>
                )}
                <div className="space-y-2">
                  <Label htmlFor="api-token-name">{t('name')}</Label>
                  <Input
                    id="api-token-name"
                    required
                    maxLength={120}
                    placeholder={t('apiTokenNamePlaceholder')}
                    value={newName}
                    aria-invalid={showNameError}
                    aria-describedby={showNameError ? 'api-token-name-error' : undefined}
                    onChange={(e) => setNewName(e.target.value)}
                    onBlur={() => setNameTouched(true)}
                    autoFocus
                  />
                  {showNameError && (
                    <p id="api-token-name-error" className="text-xs text-destructive">{t('apiTokenNameRequired')}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="api-token-expires">{t('apiTokenExpires')} <span className="text-xs text-muted-foreground">({t('optional')})</span></Label>
                  <Input
                    id="api-token-expires"
                    type="datetime-local"
                    min={expiryMin}
                    value={newExpires}
                    aria-invalid={expiryInvalid}
                    aria-describedby="api-token-expires-hint"
                    onChange={(e) => {
                      setNewExpires(e.target.value);
                      setExpiryInvalid(false);
                    }}
                  />
                  <p id="api-token-expires-hint" className={`text-xs ${expiryInvalid ? 'text-destructive' : 'text-muted-foreground'}`}>
                    {expiryInvalid ? t('apiTokenExpiryFuture') : t('apiTokenExpiryTimezone', { timeZone: localTimezone })}
                  </p>
                </div>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => closeCreate()} disabled={isCreating}>{t('cancel')}</Button>
                <Button type="submit" className="gap-2" disabled={isCreating || !newName.trim()}>
                  {isCreating ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {t('createApiToken')}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(revokeTarget)} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('revokeApiToken')}</AlertDialogTitle>
            <AlertDialogDescription>
              {revokeTarget ? t('revokeApiTokenConfirm', { name: revokeTarget.name }) : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isRevoking}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleRevoke();
              }}
              disabled={isRevoking}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isRevoking ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin rtl:ml-2 rtl:mr-0" />
                  {t('apiTokenRevoking')}
                </>
              ) : (
                t('revoke')
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('apiTokenHowToUseTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <p>{t('apiTokenHowToUseBody')}</p>
          <pre dir="ltr" className="overflow-auto rounded-lg bg-muted p-3 text-left text-xs">
{`# Point these at your TestMona instance and export your token first:
export TESTMONA_BASE_URL="https://testmona.example.com"
export TESTMONA_TOKEN="tmona_..."

# Optional preflight: resolve test-case keys before running tests
curl --max-time 30 -X POST "$TESTMONA_BASE_URL/projects/<project-id>/test-cases/resolve" \\
  -H "Authorization: Bearer $TESTMONA_TOKEN" -H "Content-Type: application/json" \\
  -d '{"keys":["[TC-007]","[P2-TC-042]"]}'

# Report results; strict=true fails with 422 when anything is unmatched
curl --max-time 30 -X POST "$TESTMONA_BASE_URL/test-runs/<run-id>/import-results" \\
  -H "Authorization: Bearer $TESTMONA_TOKEN" \\
  -F "file=@junit.xml" -F "auto_create=false" -F "strict=true" \\
  -F "build_id=$GITHUB_RUN_ID" -F "commit_sha=$GITHUB_SHA"`}
          </pre>
          <p>
            <Badge variant="outline">{t('apiTokenScopeBadge')}</Badge>{' '}
            {t('apiTokenScopeNote')}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

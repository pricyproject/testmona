import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { MessageSquare, Send, Reply, Check, CheckCircle2, Trash2, Loader2, CornerDownRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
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
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/hooks/useTranslation';
import { useDateFormat } from '@/hooks/useDateFormat';
import { useAuthStore } from '@/stores/authStore';
import { getApiErrorMessage, requirementsAPI } from '@/lib/api';
import { useRequirementComments, useRequirementCommentMembers } from '@/hooks/queries/requirementComments';
import {
  MentionTextarea,
  avatarTone,
  highlightMentions,
  initials,
  MAX_COMMENT_BODY_LENGTH,
  PLAINTEXT_DIR,
  type MemberOption,
} from '@/components/comments/MentionTextarea';
import type { RequirementComment } from '@/types';

interface Props {
  requirementId: number;
  projectId: number;
  canComment: boolean;
  canModerate: boolean;
}

export function RequirementComments({ requirementId, projectId, canComment, canModerate }: Props) {
  const { t, isRTL } = useTranslation();
  const { formatDateTime } = useDateFormat();
  const { toast } = useToast();
  const currentUser = useAuthStore((s) => s.user);

  const commentsQuery = useRequirementComments(requirementId, !!requirementId);
  const membersQuery = useRequirementCommentMembers(projectId, !!projectId);
  const comments: RequirementComment[] = commentsQuery.data ?? [];
  const members: MemberOption[] = membersQuery.data ?? [];
  const loading = commentsQuery.isLoading;
  const [body, setBody] = useState('');
  const [submittingTarget, setSubmittingTarget] = useState<'new' | number | null>(null);
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<RequirementComment | null>(null);
  const [mutatingComment, setMutatingComment] = useState(false);
  const [showResolved, setShowResolved] = useState(false);

  const memberUsernames = useMemo(
    () => new Set(members.map((m) => m.username.toLowerCase())),
    [members],
  );

  const { openCount, resolvedCount } = useMemo(() => ({
    openCount: comments.filter((c) => !c.is_resolved).length,
    resolvedCount: comments.filter((c) => c.is_resolved).length,
  }), [comments]);

  // Highlight @mentions that resolve to a known project member.
  const renderBody = (text: string) => highlightMentions(text, memberUsernames);

  const submitComment = async (text: string, parentId: number | null) => {
    const trimmed = text.trim();
    if (!canComment || !trimmed || trimmed.length > MAX_COMMENT_BODY_LENGTH || submittingTarget !== null || mutatingComment) return;
    try {
      setSubmittingTarget(parentId ?? 'new');
      await requirementsAPI.addComment(requirementId, { body: trimmed, parent_id: parentId });
      window.dispatchEvent(new CustomEvent('notifications:refresh'));
      if (parentId) { setReplyBody(''); setReplyTo(null); } else { setBody(''); }
      await commentsQuery.refetch();
    } catch (error) {
      toast({ title: t('error'), description: getApiErrorMessage(error, t('commentPostFailed')), variant: 'destructive' });
    } finally {
      setSubmittingTarget(null);
    }
  };

  const handleCommentSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submitComment(body, null);
  };

  const handleReplySubmit = (event: FormEvent<HTMLFormElement>, parentId: number) => {
    event.preventDefault();
    submitComment(replyBody, parentId);
  };

  const toggleResolved = async (comment: RequirementComment) => {
    if (mutatingComment || submittingTarget !== null || !canComment) return;
    setMutatingComment(true);
    try {
      await requirementsAPI.updateComment(comment.id, { is_resolved: !comment.is_resolved });
      await commentsQuery.refetch();
    } catch (error) {
      toast({ title: t('error'), description: getApiErrorMessage(error, t('commentUpdateFailed')), variant: 'destructive' });
    } finally {
      setMutatingComment(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || mutatingComment || !canComment) return;
    setMutatingComment(true);
    try {
      await requirementsAPI.deleteComment(deleteTarget.id);
      if (replyTo === deleteTarget.id) {
        setReplyTo(null);
        setReplyBody('');
      }
      setDeleteTarget(null);
      await commentsQuery.refetch();
    } catch (error) {
      toast({ title: t('error'), description: getApiErrorMessage(error, t('commentDeleteFailed')), variant: 'destructive' });
    } finally {
      setMutatingComment(false);
    }
  };

  const ownsComment = (c: RequirementComment) => currentUser != null && currentUser.id === c.author?.id;
  const busy = submittingTarget !== null || mutatingComment;

  const renderCommentCard = (comment: RequirementComment, depth: number) => {
    const authorName = comment.author?.full_name || comment.author?.username || t('unknownUser');
    const isReplySubmitting = submittingTarget === comment.id;
    const canSubmitReply = replyBody.trim().length > 0 && replyBody.trim().length <= MAX_COMMENT_BODY_LENGTH;
    const replyFieldId = `requirement-${requirementId}-comment-${comment.id}-reply`;
    const replyHelpId = `${replyFieldId}-help`;
    return (
      <div key={comment.id} className={depth > 0 ? 'ms-5 border-s border-slate-200 ps-4 dark:border-slate-700' : ''}>
        <div className={`rounded-lg border p-3 ${comment.is_resolved ? 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-900/50 dark:bg-emerald-950/20' : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'}`}>
          <div className="flex items-start gap-3">
            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${avatarTone(comment.author?.id ?? 0)}`}>
              {initials(authorName)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">{authorName}</span>
                <span className="text-xs text-muted-foreground">{formatDateTime(comment.created_at)}</span>
                {comment.is_resolved && (
                  <Badge className="border-0 bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                    <CheckCircle2 className="me-1 h-3 w-3" /> {t('resolved')}
                  </Badge>
                )}
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700 dark:text-slate-200" dir="auto" style={PLAINTEXT_DIR}>
                {renderBody(comment.body)}
              </p>
              {canComment && (
                <div className="mt-2 flex flex-wrap items-center gap-1">
                  {depth === 0 && (
                    <Button type="button" size="sm" variant="ghost" disabled={busy} className="h-8 px-2.5 text-xs" onClick={() => { setReplyTo(replyTo === comment.id ? null : comment.id); setReplyBody(''); }}>
                      <Reply className="me-1 h-3.5 w-3.5" /> {t('reply')}
                    </Button>
                  )}
                  {depth === 0 && (
                    <Button type="button" size="sm" variant="ghost" disabled={busy} className="h-8 px-2.5 text-xs" onClick={() => toggleResolved(comment)}>
                      <Check className="me-1 h-3.5 w-3.5" /> {comment.is_resolved ? t('reopen') : t('resolve')}
                    </Button>
                  )}
                  {(ownsComment(comment) || canModerate) && (
                    <Button type="button" size="sm" variant="ghost" disabled={busy} className="h-8 px-2.5 text-xs text-rose-600 hover:text-rose-700" onClick={() => setDeleteTarget(comment)}>
                      <Trash2 className="me-1 h-3.5 w-3.5" /> {t('delete')}
                    </Button>
                  )}
                </div>
              )}

              {canComment && replyTo === comment.id && (
                <form
                  className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40"
                  onSubmit={(event) => handleReplySubmit(event, comment.id)}
                >
                  <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <CornerDownRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <Label htmlFor={replyFieldId} className="text-xs font-medium">{t('writeReply')}</Label>
                  </div>
                  <div>
                    <MentionTextarea
                      id={replyFieldId}
                      name="reply"
                      value={replyBody}
                      onChange={setReplyBody}
                      members={members}
                      placeholder={t('writeReply')}
                      className="min-h-[88px] resize-y text-sm"
                      autoFocus
                      disabled={isReplySubmitting}
                      maxLength={MAX_COMMENT_BODY_LENGTH}
                      ariaLabel={t('writeReply')}
                      ariaDescribedBy={replyHelpId}
                      onSubmitIntent={() => submitComment(replyBody, comment.id)}
                    />
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <span id={replyHelpId} className="text-xs text-muted-foreground">
                        {t('commentCharacterCount', { count: replyBody.trim().length, max: MAX_COMMENT_BODY_LENGTH })}
                      </span>
                      <div className="flex justify-end gap-2">
                         <Button type="button" size="sm" variant="ghost" disabled={isReplySubmitting} onClick={() => { setReplyTo(null); setReplyBody(''); }}>{t('cancel')}</Button>
                         <Button type="submit" size="sm" disabled={busy || !canSubmitReply}>
                          {isReplySubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : t('submitReply')}
                        </Button>
                      </div>
                    </div>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
        {comment.replies?.length > 0 && (
          <div className="mt-2 space-y-2">
            {comment.replies.map((reply) => renderCommentCard(reply, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const visible = showResolved ? comments : comments.filter((c) => !c.is_resolved);
  const isCommentSubmitting = submittingTarget === 'new';
  const canSubmitComment = body.trim().length > 0 && body.trim().length <= MAX_COMMENT_BODY_LENGTH;
  const commentFieldId = `requirement-${requirementId}-new-comment`;
  const commentHelpId = `${commentFieldId}-help`;

  return (
    <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900" dir={isRTL ? 'rtl' : 'ltr'}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-5 w-5 text-slate-500" />
          <h2 className="text-lg font-semibold">{t('commentsReview')}</h2>
          <Badge variant="secondary">{openCount} {t('open')}</Badge>
          {resolvedCount > 0 && (
            <button type="button" onClick={() => setShowResolved((v) => !v)} className="text-xs text-muted-foreground underline-offset-2 hover:underline">
              {showResolved ? t('hideResolved') : t('showResolvedCount', { n: resolvedCount })}
            </button>
          )}
        </div>
      </div>

      {canComment && (
        <form className="mb-5 flex items-start gap-3" onSubmit={handleCommentSubmit}>
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${avatarTone(currentUser?.id ?? 0)}`}>
            {initials(currentUser?.full_name || currentUser?.username)}
          </span>
          <div className="flex-1">
            <Label htmlFor={commentFieldId} className="sr-only">{t('addCommentPlaceholder')}</Label>
            <MentionTextarea
              id={commentFieldId}
              name="comment"
              value={body}
              onChange={setBody}
              members={members}
              placeholder={t('addCommentPlaceholder')}
              className="min-h-[96px] resize-y text-sm"
              disabled={isCommentSubmitting}
              maxLength={MAX_COMMENT_BODY_LENGTH}
              ariaLabel={t('addCommentPlaceholder')}
              ariaDescribedBy={commentHelpId}
              onSubmitIntent={() => submitComment(body, null)}
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span id={commentHelpId} className="text-xs text-muted-foreground">
                {t('mentionHint')} · {t('commentCharacterCount', { count: body.trim().length, max: MAX_COMMENT_BODY_LENGTH })}
              </span>
              <Button type="submit" size="sm" disabled={busy || !canSubmitComment}>
                {isCommentSubmitting ? <Loader2 className={`h-4 w-4 animate-spin ${isRTL ? 'ml-2' : 'mr-2'}`} /> : <Send className={`h-4 w-4 ${isRTL ? 'ml-2' : 'mr-2'}`} />}
                {t('comment')}
              </Button>
            </div>
          </div>
        </form>
      )}

      {commentsQuery.isError && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-3 text-sm text-destructive">
          {t('commentsLoadFailed')}
          <Button type="button" size="sm" variant="outline" onClick={() => void commentsQuery.refetch()}>{t('retry')}</Button>
        </div>
      )}
      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
        </div>
      ) : visible.length === 0 ? (
        !commentsQuery.isError && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t(resolvedCount ? 'noOpenRequirementComments' : canComment ? 'noCommentsYet' : 'noRequirementComments')}
          </p>
        )
      ) : (
        <div className="space-y-3">
          {visible.map((comment) => renderCommentCard(comment, 0))}
        </div>
      )}

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && !mutatingComment && setDeleteTarget(null)}>
        <AlertDialogContent dir={isRTL ? 'rtl' : 'ltr'}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteCommentTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteCommentDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutatingComment}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={mutatingComment} onClick={(e) => { e.preventDefault(); handleDelete(); }} className="bg-rose-600 hover:bg-rose-700">
              {t(mutatingComment ? 'loading' : 'delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

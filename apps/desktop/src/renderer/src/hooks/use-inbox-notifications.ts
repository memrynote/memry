import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import { onInboxSnoozeDue } from '@/services/inbox-service'
import { inboxKeys } from '@/hooks/use-inbox'

// The OS banner for a resurface is raised once by the Rust snooze pass
// (`shell/inbox_review.rs`), not here: this hook runs in every window and every
// mounted inbox page, so it refreshes the list and toasts.
export function useInboxNotifications(): void {
  const queryClient = useQueryClient()
  const { t } = useT('inbox')

  useEffect(() => {
    const unsubscribe = onInboxSnoozeDue((event) => {
      const { items: dueItems } = event
      if (dueItems.length > 0) {
        void queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })

        const count = dueItems.length
        const itemTitle = dueItems[0].title

        // One ICU message covers both shapes: the `=1` branch names the item,
        // every other count falls through to the plural categories.
        toast.info(t('snoozeDue.toast', { count, itemTitle }))
      }
    })

    return () => unsubscribe()
  }, [queryClient, t])
}

import { settingsService } from '@/services/settings-service'

/**
 * The renderer's record of the tour. Older app versions read only this one, so it
 * is still written and a downgrade does not show the tour again.
 */
export const TOUR_KEY = 'memry:onboarding:tour:v1'

/** Dismissing the tour is local. The wizard must save the vault before declaring success. */
export async function recordOnboarded(expectedVaultPath?: string): Promise<void> {
  if (expectedVaultPath === undefined) localStorage.setItem(TOUR_KEY, '1')
  const result = await settingsService.setGeneralSettings({
    onboardingCompleted: true,
    expectedVaultPath
  })
  if (expectedVaultPath !== undefined) {
    if (!result.success) throw new Error('Could not save onboarding completion')
    localStorage.setItem(TOUR_KEY, '1')
  }
}

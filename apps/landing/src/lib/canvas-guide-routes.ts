import { lazyPage } from './lazy-page'

export const canvasGuideRoutes = [
  {
    path: '/features/create-a-canvas',
    Component: lazyPage(() => import('@/pages/CreateACanvas'), 'CreateACanvasPage')
  },
  {
    path: '/features/add-vault-items-to-a-canvas',
    Component: lazyPage(
      () => import('@/pages/AddVaultItemsToACanvas'),
      'AddVaultItemsToACanvasPage'
    )
  },
  {
    path: '/features/connect-cards-on-a-canvas',
    Component: lazyPage(() => import('@/pages/ConnectCardsOnACanvas'), 'ConnectCardsOnACanvasPage')
  },
  {
    path: '/features/group-cards-by-similarity',
    Component: lazyPage(
      () => import('@/pages/GroupCardsBySimilarity'),
      'GroupCardsBySimilarityPage'
    )
  },
  {
    path: '/features/organize-cards-into-sections',
    Component: lazyPage(
      () => import('@/pages/OrganizeCardsIntoSections'),
      'OrganizeCardsIntoSectionsPage'
    )
  },
  {
    path: '/features/arrange-cards-by-property',
    Component: lazyPage(
      () => import('@/pages/ArrangeCardsByProperty'),
      'ArrangeCardsByPropertyPage'
    )
  },
  {
    path: '/features/turn-a-mind-map-into-a-canvas',
    Component: lazyPage(
      () => import('@/pages/TurnAMindMapIntoACanvas'),
      'TurnAMindMapIntoACanvasPage'
    )
  },
  {
    path: '/features/organize-canvases-in-folders',
    Component: lazyPage(
      () => import('@/pages/OrganizeCanvasesInFolders'),
      'OrganizeCanvasesInFoldersPage'
    )
  },
  {
    path: '/features/link-a-shape-to-a-vault-item',
    Component: lazyPage(
      () => import('@/pages/LinkAShapeToAVaultItem'),
      'LinkAShapeToAVaultItemPage'
    )
  },
  {
    path: '/features/use-the-shape-library',
    Component: lazyPage(() => import('@/pages/UseTheShapeLibrary'), 'UseTheShapeLibraryPage')
  }
]

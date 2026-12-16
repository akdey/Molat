import React, { Suspense, lazy } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { useLibraryStore } from '../store/useLibraryStore';
import type { AlcoveBookItem } from '../types/book';
import { PageSkeletonLoader } from '../components/PageSkeletonLoader';
import { HomeDashboard } from '../components/HomeDashboard';
import { ShelfScreen } from '../screens/ShelfScreen';

const LibraryInsights = lazy(() => import('../components/LibraryInsights').then((m) => ({ default: m.LibraryInsights })));
const HeatmapScreen = lazy(() => import('../components/HeatmapScreen').then((m) => ({ default: m.HeatmapScreen })));
const WishlistScreen = lazy(() => import('../components/WishlistScreen').then((m) => ({ default: m.WishlistScreen })));
const LendingLedger = lazy(() => import('../components/LendingLedger').then((m) => ({ default: m.LendingLedger })));
const ProfileScreen = lazy(() => import('../components/ProfileScreen').then((m) => ({ default: m.ProfileScreen })));
const AlcoveScreen = lazy(() => import('../components/AlcoveScreen').then((m) => ({ default: m.AlcoveScreen })));
const AddaScreen = lazy(() => import('../components/AddaScreen').then((m) => ({ default: m.AddaScreen })));
const MenuHubScreen = lazy(() => import('../components/MenuHubScreen').then((m) => ({ default: m.MenuHubScreen })));

type TabId =
  | 'home'
  | 'shelf'
  | 'insights'
  | 'tracker'
  | 'wishlist'
  | 'maintenance'
  | 'lending'
  | 'alcoves'
  | 'adda'
  | 'profile'
  | 'more';

interface TabRouterProps {
  switchTab: (tab: TabId) => void;
  onSelectAlcoveBook: (book: AlcoveBookItem) => void;
}

export const TabRouter: React.FC<TabRouterProps> = ({ switchTab, onSelectAlcoveBook }) => {
  const {
    activeTab,
    books,
    portfolio,
    streakSummary,
    loading,
    refreshing,
    openQuickLog,
    setSelectedBook,
  } = useLibraryStore();

  if ((loading || refreshing) && books.length === 0) {
    return <PageSkeletonLoader activeTab={activeTab} />;
  }

  return (
    <AnimatePresence initial={false}>
      <motion.div
        key={activeTab}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.08, ease: 'easeOut' }}
        className="space-y-6 flex-1 flex flex-col"
      >
        <Suspense fallback={<PageSkeletonLoader activeTab={activeTab} />}>
          {activeTab === 'home' && (
            <HomeDashboard
              books={books}
              streakSummary={streakSummary}
              openQuickLog={openQuickLog}
              setSelectedBook={setSelectedBook}
              setActiveTab={switchTab}
            />
          )}

          {activeTab === 'insights' && (
            <LibraryInsights
              books={books}
              portfolio={portfolio}
              streakSummary={streakSummary}
            />
          )}

          {activeTab === 'tracker' && <HeatmapScreen />}
          {activeTab === 'wishlist' && <WishlistScreen />}
          {activeTab === 'lending' && <LendingLedger />}
          {activeTab === 'profile' && <ProfileScreen />}
          {activeTab === 'alcoves' && <AlcoveScreen />}
          {activeTab === 'adda' && <AddaScreen />}
          {activeTab === 'more' && <MenuHubScreen />}

          {(activeTab === 'shelf' || activeTab === 'maintenance') && (
            <ShelfScreen onSelectAlcoveBook={onSelectAlcoveBook} />
          )}
        </Suspense>
      </motion.div>
    </AnimatePresence>
  );
};

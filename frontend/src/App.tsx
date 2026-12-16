import { useEffect, useState, useRef, Suspense, lazy } from 'react';
import { useLibraryStore } from './store/useLibraryStore';
import { verifyEmailLinkToken, joinAlcove } from './api/client';
import type { AlcoveBookItem } from './types/book';

import { AppShell } from './layouts/AppShell';
import { TabRouter } from './layouts/TabRouter';
import { AuthScreen } from './components/AuthScreen';
import { ToastContainer } from './components/ToastContainer';

const BookDetailDrawer = lazy(() => import('./components/BookDetailDrawer').then((m) => ({ default: m.BookDetailDrawer })));
const QuickLogModal = lazy(() => import('./components/QuickLogModal').then((m) => ({ default: m.QuickLogModal })));
const FocusReadingRoomModal = lazy(() => import('./components/FocusReadingRoomModal').then((m) => ({ default: m.FocusReadingRoomModal })));
const BarcodeScannerModal = lazy(() => import('./components/BarcodeScannerModal').then((m) => ({ default: m.BarcodeScannerModal })));
const LendBookDrawer = lazy(() => import('./components/LendBookDrawer').then((m) => ({ default: m.LendBookDrawer })));
const PickNextReadModal = lazy(() => import('./components/PickNextReadModal').then((m) => ({ default: m.PickNextReadModal })));
const EmailVerificationModal = lazy(() => import('./components/EmailVerificationModal').then((m) => ({ default: m.EmailVerificationModal })));
const AlcoveBookDrawer = lazy(() => import('./components/AlcoveBookDrawer').then((m) => ({ default: m.AlcoveBookDrawer })));

export default function App() {
  const {
    books,
    activeTab,
    setActiveTab,
    selectedBook,
    setSelectedBook,
    quickLogOpen,
    openQuickLog,
    focusRoomOpen,
    scannerOpen,
    lendingModalOpen,
    pickNextModalOpen,
    setPickNextModalOpen,
    updateBookDetails,
    loadAllData,
    authToken,
    setEmailVerified,
    verifyEmailModalOpen,
    setVerifyEmailModalOpen,
    setShelfScope,
    loadAlcoves,
    addToast,
    logout,
  } = useLibraryStore();

  const [centerMenuOpen, setCenterMenuOpen] = useState(false);
  const [selectedAlcoveBook, setSelectedAlcoveBook] = useState<AlcoveBookItem | null>(null);

  // Per-tab scroll position memory
  const scrollPositions = useRef<Record<string, number>>({});

  const switchTab = (newTab: typeof activeTab) => {
    if (newTab === activeTab) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setCenterMenuOpen(false);
      return;
    }
    scrollPositions.current[activeTab] = window.scrollY;
    setCenterMenuOpen(false);
    setActiveTab(newTab);
  };

  useEffect(() => {
    const targetY = scrollPositions.current[activeTab] ?? 0;
    const raf = requestAnimationFrame(() => {
      window.scrollTo({ top: targetY, behavior: 'instant' });
    });
    return () => cancelAnimationFrame(raf);
  }, [activeTab]);

  useEffect(() => {
    if (authToken) {
      loadAllData();
    }
  }, [authToken, loadAllData]);

  // Handle clickable email verification & Alcove invite deep-links
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verifyToken = params.get('verify_token');
    const joinCode = params.get('join_alcove');

    if (verifyToken) {
      verifyEmailLinkToken(verifyToken)
        .then(() => {
          setEmailVerified(true);
          addToast('Email verified successfully!', 'success');
          if (authToken) loadAllData(true);
        })
        .catch((err: any) => {
          addToast(err.message || 'Verification link is invalid or expired.', 'error');
        })
        .finally(() => {
          params.delete('verify_token');
          const nextSearch = params.toString();
          window.history.replaceState({}, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`);
        });
    }

    if (joinCode && authToken) {
      joinAlcove(joinCode)
        .then(async (res) => {
          addToast(`Joined ${res.name}!`, 'success');
          await loadAlcoves();
          setShelfScope('alcove');
          setActiveTab('shelf');
        })
        .catch((err: any) => {
          addToast(err.message || 'Could not join Alcove. Verify email first if needed.', 'error');
        })
        .finally(() => {
          params.delete('join_alcove');
          const nextSearch = params.toString();
          window.history.replaceState({}, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`);
        });
    }
  }, [authToken]);

  useEffect(() => {
    const handleUnauthorized = () => {
      logout();
    };
    window.addEventListener('molat:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('molat:unauthorized', handleUnauthorized);
  }, [logout]);

  if (!authToken) {
    return (
      <>
        <AuthScreen />
        <ToastContainer />
      </>
    );
  }

  return (
    <>
      <AppShell
        switchTab={switchTab}
        centerMenuOpen={centerMenuOpen}
        setCenterMenuOpen={setCenterMenuOpen}
      >
        <TabRouter
          switchTab={switchTab}
          onSelectAlcoveBook={setSelectedAlcoveBook}
        />
      </AppShell>

      {/* Global Modals & Drawers (Lazy-loaded on demand) */}
      <Suspense fallback={null}>
        {selectedBook && <BookDetailDrawer />}
        {quickLogOpen && <QuickLogModal />}
        {focusRoomOpen && <FocusReadingRoomModal />}
        {scannerOpen && <BarcodeScannerModal />}
        {lendingModalOpen && <LendBookDrawer />}
        {pickNextModalOpen && (
          <PickNextReadModal
            isOpen={pickNextModalOpen}
            onClose={() => setPickNextModalOpen(false)}
            books={books}
            onStartReading={async (book) => {
              try {
                await updateBookDetails(book.book_id, { reading_status: 'READING' });
                openQuickLog(book);
              } catch (err) {
                console.error('Failed to transition book to reading:', err);
              }
            }}
            onOpenDetails={(book) => setSelectedBook(book)}
          />
        )}
        {verifyEmailModalOpen && (
          <EmailVerificationModal isOpen={verifyEmailModalOpen} onClose={() => setVerifyEmailModalOpen(false)} />
        )}
        {selectedAlcoveBook && (
          <AlcoveBookDrawer book={selectedAlcoveBook} onClose={() => setSelectedAlcoveBook(null)} />
        )}
      </Suspense>
      <ToastContainer />
    </>
  );
}

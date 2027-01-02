import StockPage from './components/shopping/StockPage'
import { useEffect, useState } from 'react'
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom'
import { usePinAuth } from './hooks/usePinAuth'
import { useAutoSave, loadInitialData } from './hooks/useAutoSave'
import { useWeekLoader } from './hooks/useWeekLoader'
import { useWeekStore } from './store/weekStore'
import AppShell from './components/layout/AppShell'
import LoginPage from './components/auth/LoginPage'
import SummaryPage from './components/SummaryPage'
import WeekPlanPage from './components/WeekPlanPage'
import LibraryPage from './components/library/LibraryPage'
import ShoppingPage from './components/shopping/ShoppingPage'
import SettingsPage from './components/settings/SettingsPage'
import RecipePage from './components/recipe/RecipePage'
import GamePanel from './components/game/GamePanel'
import GameOverlay from './components/game/GameOverlay'
import FeedbackWidget from './components/feedback/FeedbackWidget'
import { useGameTracker } from './hooks/useGameTracker'
import { useAutoDishImages } from './hooks/useAutoDishImages'
import { useGameStore } from './store/gameStore'
import { startProductSync } from './store/productSync'
import { startWeekBackup } from './store/weekBackup'
import { startRecipeSync } from './store/recipeSync'

export default function App() {
  const { authed, login, logout } = usePinAuth()
  const [dataLoaded, setDataLoaded] = useState(false)
  const { status: saveStatus, savedAt, saveError, saveNow } = useAutoSave()
  const loadWeek = useWeekLoader()
  const activeWeekId = useWeekStore(s => s.activeWeekId)
  const gameMode = useGameStore(s => s.data.gameMode)
  useGameTracker()
  useAutoDishImages(authed && dataLoaded)

  useEffect(() => {
    document.body.classList.toggle('game-mode', gameMode)
    return () => { document.body.classList.remove('game-mode') }
  }, [gameMode])

  // Load data once after login
  useEffect(() => {
    if (!authed || dataLoaded) return
    loadInitialData().then(() => setDataLoaded(true))
  }, [authed, dataLoaded])

  // Share the store product index with the household's other devices
  useEffect(() => {
    if (authed) startProductSync()
  }, [authed])

  // Unsaved week changes survive a reload
  useEffect(() => { startWeekBackup() }, [])

  // Recipe edits reach the shopping lists that use them
  useEffect(() => { startRecipeSync() }, [])

  // Load the active week whenever it changes
  useEffect(() => {
    if (!dataLoaded) return
    loadWeek(activeWeekId)
  }, [activeWeekId, dataLoaded, loadWeek])

  if (!authed) {
    return <LoginPage onLogin={login} />
  }

  return (
    <>
      <HashRouter>
        <Routes>
          <Route element={<AppShell logout={logout} saveStatus={saveStatus} savedAt={savedAt} saveError={saveError} onRetrySave={saveNow} />}>
            <Route path="recept"    element={<RecipePage />} />
            <Route index element={<SummaryPage />} />
            <Route path="planera" element={<WeekPlanPage />} />
            <Route path="bibliotek" element={<LibraryPage />} />
            <Route path="inkop"     element={<ShoppingPage />} />
            <Route path="inst"      element={<SettingsPage />} />
            <Route path="spel"      element={<GamePanel />} />
            <Route path="forrad"    element={<StockPage />} />
            {/* Mobile renders its "Mer" menu in AppShell; desktop has it all in the sidebar */}
            <Route path="mer"       element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
        <FeedbackWidget />
      </HashRouter>
      <GameOverlay />
    </>
  )
}

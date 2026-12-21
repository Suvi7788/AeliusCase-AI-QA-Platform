import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { MantineProvider, createTheme } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import { Layout } from './components/Layout';
import { DashboardPage } from './pages/Dashboard';
import { StoryTestingPage } from './pages/StoryTesting';
import { TestCasesPage } from './pages/TestCases';
import { TestCaseDetailsPage } from './pages/TestCaseDetails';
import { AutomationPage } from './pages/Automation';
import { ExecutionPage } from './pages/Execution';
import { AnalysisPage } from './pages/Analysis';
import { ReportsPage } from './pages/Reports';
import { AssistantPage } from './pages/Assistant';
import { SettingsPage } from './pages/Settings';
import { ResultsPage } from './pages/Results';
import { ResultDetailsPage } from './pages/ResultDetails';
import { RunDetailsPage } from './pages/RunDetails';
import { TestHistoryPage } from './pages/TestHistory';

const theme = createTheme({ primaryColor: 'indigo', defaultRadius: 'md', fontFamily: 'Segoe UI, Inter, system-ui, sans-serif' });
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="light">
      <Notifications position="top-right" />
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/stories" element={<StoryTestingPage />} />
              <Route path="/stories/:id" element={<StoryTestingPage />} />
              <Route path="/test-cases" element={<TestCasesPage />} />
              <Route path="/test-cases/:id" element={<TestCaseDetailsPage />} />
              <Route path="/automation" element={<AutomationPage />} />
              <Route path="/executions" element={<ExecutionPage />} />
              <Route path="/executions/:id" element={<ExecutionPage />} />
              <Route path="/results" element={<ResultsPage />} />
              <Route path="/results/:id" element={<ResultDetailsPage />} />
              <Route path="/runs/:id" element={<RunDetailsPage />} />
              <Route path="/tests/:id" element={<TestHistoryPage />} />
              <Route path="/analysis" element={<AnalysisPage />} />
              <Route path="/assistant" element={<AssistantPage />} />
              <Route path="/assistant/:id" element={<AssistantPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>
    </MantineProvider>
  </React.StrictMode>,
);

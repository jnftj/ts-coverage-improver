import { Component, type ErrorInfo, type PropsWithChildren } from 'react';
import { Button } from '@/components/button';
import { Page } from '@/components/page';

export class DashboardErrorBoundary extends Component<PropsWithChildren, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Dashboard render failed', error, info.componentStack);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Page>
        <h1>The dashboard could not load</h1>
        <Button className="mt-4" onClick={() => window.location.reload()}>
          Reload dashboard
        </Button>
      </Page>
    );
  }
}

import { Component, type ComponentChildren } from 'preact';
import { Message } from './States';

/** Without this, an error while drawing leaves a dead picture that no longer reacts to anything. */
export class ErrorBoundary extends Component<{ children: ComponentChildren }, { error: string | null }> {
  state = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown) {
    console.error(error);
  }

  render() {
    if (this.state.error === null) return this.props.children;
    return (
      <Message
        title="The graph stopped because of an error"
        detail={`If you have just updated the extension, run "Developer: Reload Window" from the Command Palette. (${this.state.error})`}
      >
        <button type="button" className="btn outline" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </Message>
    );
  }
}

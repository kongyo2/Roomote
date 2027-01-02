import {
  render404Page,
  renderCompletedPage,
  renderResumingPage,
  renderUnavailablePage,
} from '../error-pages';
import { PREVIEW_WIDGET } from '../preview-widget';

describe('preview-proxy branding', () => {
  it('uses the current logo asset in the injected widget', () => {
    expect(PREVIEW_WIDGET).toContain(
      "var roomoteLogoUrl = roomoteAppUrl + '/logos/r.svg';",
    );
  });

  it.each([
    render404Page('0123456789abc'),
    renderUnavailablePage('0123456789abc'),
    renderCompletedPage('0123456789abc'),
    renderResumingPage('0123456789abc', '123'),
  ])('uses the current logo asset in rendered status pages', (page) => {
    expect(page).toContain('/logos/r.svg');
  });

  it('uses the app colours in both colour schemes of the status pages', () => {
    const page = render404Page('0123456789abc');

    // The HSL forms of the web app's page and text tokens.
    expect(page).toContain('--background: 38.6 50% 94.5%;'); // #f8f3ea
    expect(page).toContain('--foreground: 30 7.7% 15.3%;'); // #2a2724
    expect(page).toContain('--background: 36 8.5% 11.6%;'); // #201e1b
    expect(page).toContain('--foreground: 37.1 53.8% 92.4%;'); // #f6eee1
  });

  it('does not fade the steps that are still to come', () => {
    const page = renderResumingPage('0123456789abc', '123');

    expect(page).toMatch(
      /\.step\.pending \.step-icon \{ color: hsl\(var\(--muted-foreground\)\); \}/,
    );
    expect(page).toMatch(
      /\.step\.pending \.step-text \{ color: hsl\(var\(--muted-foreground\)\); \}/,
    );
  });

  it('uses graphite for the widget and slate for the element picker', () => {
    expect(PREVIEW_WIDGET).toContain('background: #242422;');
    expect(PREVIEW_WIDGET).toContain('border: 2px solid #3c5a92;');
    expect(PREVIEW_WIDGET).toContain('background: rgba(60,90,146,0.1);');
  });

  it('uses the shared left-aligned treatment for resume failures', () => {
    const page = renderResumingPage('0123456789abc', '123');

    expect(page).not.toContain('error-icon');
    expect(page).toContain('<h1 class="title">Resume Failed</h1>');
    expect(page).toContain('<a class="button"');
  });
});

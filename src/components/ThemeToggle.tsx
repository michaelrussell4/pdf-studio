import { useEffect } from 'react';
import { Moon, Sun } from 'lucide-react';

const STORAGE_KEY = 'color-scheme';

function getSystemScheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getRenderedScheme(): 'light' | 'dark' {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const content = meta?.content;
  if (content === 'light' || content === 'dark') return content;
  return getSystemScheme();
}

function applyScheme(value: 'light' | 'dark' | 'light dark'): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) meta.content = value;
}

export function ThemeToggle() {
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      if (event.newValue === 'light' || event.newValue === 'dark') {
        applyScheme(event.newValue);
      } else {
        applyScheme('light dark');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const toggle = () => {
    const current = getRenderedScheme();
    const target: 'light' | 'dark' = current === 'dark' ? 'light' : 'dark';
    const system = getSystemScheme();

    if (target === system) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore storage errors (private mode / blocked storage)
      }
      applyScheme('light dark');
    } else {
      try {
        localStorage.setItem(STORAGE_KEY, target);
      } catch {
        // Ignore storage errors
      }
      applyScheme(target);
    }
  };

  return (
    <button
      type="button"
      onClick={toggle}
      className="btn-secondary !px-2.5 !py-2"
      aria-label="Toggle color theme"
      title="Toggle light/dark theme"
    >
      <span className="theme-icon-sun items-center" aria-hidden="true">
        <Sun className="h-4 w-4" />
      </span>
      <span className="theme-icon-moon items-center" aria-hidden="true">
        <Moon className="h-4 w-4" />
      </span>
    </button>
  );
}

import 'fake-indexeddb/auto';
import { render, screen } from '@testing-library/react';
import { waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';

describe('empty home', () => {
  it('shows a Traditional Chinese empty state with an import entry', async () => {
    render(<App />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('每一次訓練');
    await waitFor(() => expect(screen.getByRole('heading', { name: '準備好開始記錄了嗎？' })).toBeInTheDocument());
    expect(screen.getByText('匯入 JSON 課表')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '驗證並預覽' })).toBeInTheDocument();
  });
});

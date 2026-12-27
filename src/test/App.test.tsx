import 'fake-indexeddb/auto';
import { render, screen } from '@testing-library/react';
import { waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';

describe('empty home', () => {
  it('shows a Traditional Chinese empty state without slogan and with unified backup/cloud panel', async () => {
    render(<App />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('SprintLog');
    expect(screen.queryByText(/每一次訓練/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('heading', { name: '準備好開始記錄了嗎？' })).toBeInTheDocument());
    expect(screen.getByText('匯入 JSON 課表')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '驗證並預覽' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '備份與雲端同步' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '私人雲端同步' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '本機備份' })).toBeInTheDocument();
  });
});

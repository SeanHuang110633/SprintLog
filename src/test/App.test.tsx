import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';

describe('empty home', () => {
  it('shows a truthful Traditional Chinese empty state', () => {
    render(<App />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('每一次訓練');
    expect(screen.getByRole('heading', { name: '準備好開始記錄了嗎？' })).toBeInTheDocument();
    expect(screen.getByText('課表匯入功能建置中')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /匯入/ })).not.toBeInTheDocument();
  });
});

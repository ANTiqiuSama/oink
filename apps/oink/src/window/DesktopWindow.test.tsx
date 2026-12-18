// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OinkProvider } from 'oink-ui';
import { shell } from '../api/client';
import { DesktopWindow } from './DesktopWindow';

vi.mock('../api/transport',()=>({inTauri:true}));
beforeAll(()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
  Object.defineProperty(window,'matchMedia',{value:()=>({matches:false,addEventListener(){},removeEventListener(){}})});
});
beforeEach(()=>{vi.spyOn(shell,'titleTouchRegion').mockResolvedValue();});
afterEach(()=>{cleanup();vi.restoreAllMocks();});
describe('native macOS titlebar',()=>{
  it('applies the actual native centre to the macOS toolbar',async()=>{
    vi.spyOn(shell,'titlebarCenter').mockResolvedValue(50);
    vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue({top:24,height:44} as DOMRect);
    const noop=()=>{};
    const {container}=render(<OinkProvider><DesktopWindow platform="mac" state={{maximized:false,minimized:false,closed:false}} active title="Oink" onMinimize={noop} onToggleMaximize={noop} onClose={noop} onActivate={noop} navOpen onToggleNav={noop} nav={()=>null}>Canvas</DesktopWindow></OinkProvider>);
    await waitFor(()=>expect(container.querySelector<HTMLElement>('.win__titlebar')!.style.getPropertyValue('--native-controls-offset')).toBe('4px'));
  });
  it('reserves the native control space on the same toolbar row as the sidebar toggle',()=>{
    const noop=()=>{};
    const {container}=render(<OinkProvider><DesktopWindow platform="mac" state={{maximized:false,minimized:false,closed:false}} active title="Oink" onMinimize={noop} onToggleMaximize={noop} onClose={noop} onActivate={noop} navOpen onToggleNav={noop} nav={()=>null}>Canvas</DesktopWindow></OinkProvider>);
    const lights=container.querySelector<HTMLElement>('.mac-lights')!;
    const toggle=screen.getByRole('button',{expanded:true});
    expect(lights.style.visibility).toBe('hidden');
    expect(lights.style.pointerEvents).toBe('none');
    expect(lights.nextElementSibling).toBe(toggle);
    expect(lights.parentElement?.className).toBe('win__titlebar');
    expect(lights.parentElement?.hasAttribute('data-tauri-drag-region')).toBe(true);
  });
  it('starts a native move only on a direct primary single press',()=>{
    vi.spyOn(shell,'titlebarCenter').mockResolvedValue(null);
    const start=vi.spyOn(shell,'startTitleDrag').mockResolvedValue();
    const noop=()=>{};
    const {container}=render(<OinkProvider><DesktopWindow platform="mac" state={{maximized:false,minimized:false,closed:false}} active title="Oink" onMinimize={noop} onToggleMaximize={noop} onClose={noop} onActivate={noop} navOpen onToggleNav={noop} nav={()=>null}>Canvas</DesktopWindow></OinkProvider>);
    const bar=container.querySelector('.win__titlebar')!;
    fireEvent.mouseDown(screen.getByRole('button',{expanded:true}),{button:0,detail:1});
    fireEvent.mouseDown(bar,{button:2,detail:1});
    fireEvent.mouseDown(bar,{button:0,detail:2});
    expect(start).not.toHaveBeenCalled();
    expect(fireEvent.mouseDown(bar,{button:0,detail:1})).toBe(false);
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe('macOS titlebar touch',()=>{
  const finger=(target:Element)=>{window.__oinkTouchPress=(window.__oinkTouchPress??0)+1;window.__oinkTouchAt=performance.now();fireEvent.pointerDown(target);};
  const mouse=(target:Element)=>fireEvent.pointerDown(target);
  const titlebar=(onToggleMaximize=()=>{})=>{
    vi.spyOn(shell,'titlebarCenter').mockResolvedValue(null);
    const noop=()=>{};
    const {container}=render(<OinkProvider><DesktopWindow platform="mac" state={{maximized:false,minimized:false,closed:false}} active title="Oink" onMinimize={noop} onToggleMaximize={onToggleMaximize} onClose={noop} onActivate={noop} navOpen onToggleNav={noop} nav={()=>null}>Canvas</DesktopWindow></OinkProvider>);
    return container.querySelector('.win__titlebar')!;
  };
  it('leaves a finger press to the native touch move',()=>{
    const start=vi.spyOn(shell,'startTitleDrag').mockResolvedValue();
    const bar=titlebar();
    finger(bar);
    fireEvent.mouseDown(bar,{button:0,detail:1});
    expect(start).not.toHaveBeenCalled();
    mouse(bar);
    fireEvent.mouseDown(bar,{button:0,detail:1});
    expect(start).toHaveBeenCalledTimes(1);
  });
  it('zooms on two quick taps and on a double-click, never on single clicks',()=>{
    const zoom=vi.fn();
    const bar=titlebar(zoom);
    finger(bar);
    fireEvent.click(bar,{detail:1});
    expect(zoom).not.toHaveBeenCalled();
    finger(bar);
    fireEvent.click(bar,{detail:1});
    expect(zoom).toHaveBeenCalledTimes(1);
    // A tap that AppKit already counts as a double-click zooms once, through dblclick.
    finger(bar);
    fireEvent.click(bar,{detail:1});
    finger(bar);
    fireEvent.click(bar,{detail:2});
    fireEvent.doubleClick(bar,{detail:2});
    expect(zoom).toHaveBeenCalledTimes(2);
    // Mouse clicks still need a real double-click.
    mouse(bar);
    fireEvent.click(bar,{detail:1});
    mouse(bar);
    fireEvent.click(bar,{detail:1});
    expect(zoom).toHaveBeenCalledTimes(2);
  });
  it('tells the shell where a finger may move the window',async()=>{
    const bar=titlebar();
    await waitFor(()=>expect(shell.titleTouchRegion).toHaveBeenCalled());
    expect(bar.classList.contains('win__titlebar')).toBe(true);
  });
});

describe('Windows titlebar isolation',()=>{
  it('keeps Windows controls and never requests macOS frame alignment',()=>{
    const query=vi.spyOn(shell,'titlebarCenter').mockResolvedValue(50);
    const noop=()=>{};
    const {container}=render(<OinkProvider><DesktopWindow platform="win" state={{maximized:false,minimized:false,closed:false}} active title="Oink" onMinimize={noop} onToggleMaximize={noop} onClose={noop} onActivate={noop} navOpen onToggleNav={noop} nav={()=>null}>Canvas</DesktopWindow></OinkProvider>);
    expect(container.querySelector('.mac-lights')).toBeNull();
    expect(container.querySelectorAll('.win-cap')).toHaveLength(3);
    expect(container.querySelector<HTMLElement>('.win__titlebar')!.style.getPropertyValue('--native-controls-offset')).toBe('');
    expect(query).not.toHaveBeenCalled();
  });
});

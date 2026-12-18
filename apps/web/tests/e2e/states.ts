import type { Page } from '@playwright/test';
import { advance, open } from './harness';

export type Screen = 'station' | 'run' | 'review' | 'train' | 'results' | 'account' | 'gate';

export interface State {
  /** Test title prefix and, slugged, the baseline file name. */
  name: string;
  screen: Screen;
  /** Reaches the state. Uses only URLs and selectors that exist on both the prototype and the app. */
  drive: (page: Page) => Promise<void>;
}

/** The reference states of SPEC D.1. This one table drives the prototype for baselines and the app for comparison. */
export const STATES: State[] = [
  { name: 'station drive', screen: 'station', drive: (page) => open(page, '/#station') },
  { name: 'station watch', screen: 'station', drive: (page) => open(page, '/?log#station') },
  {
    name: 'station setup popover open',
    screen: 'station',
    drive: async (page) => {
      await open(page, '/?log#station');
      await page.locator('#logbtn').click();
    },
  },
  { name: 'run idle', screen: 'run', drive: (page) => open(page, '/#run') },
  {
    name: 'run expanded task demo',
    screen: 'run',
    drive: async (page) => {
      await open(page, '/#run');
      await page.locator('#rtask').click();
      await page.locator('#critsum').click();
      await page.locator('#plan > summary').click();
    },
  },
  {
    name: 'run in progress',
    screen: 'run',
    drive: async (page) => {
      await open(page, '/#run');
      await page.locator('#lrun').click();
      await advance(page, 4000);
    },
  },
  {
    name: 'run watch',
    screen: 'run',
    drive: async (page) => {
      await open(page, '/?log#run');
      await page.locator('#critsum').click();
    },
  },
  { name: 'review list with run selected', screen: 'review', drive: (page) => open(page, '/#review') },
  {
    name: 'review details drawer open',
    screen: 'review',
    drive: async (page) => {
      await open(page, '/?detail#review');
      // Below 760px the button is hidden by CSS; the click still toggles the drawer state on both targets.
      await page.locator('#info').dispatchEvent('click');
    },
  },
  { name: 'review with segment editor open', screen: 'review', drive: (page) => open(page, '/?edit&detail#review') },
  {
    name: 'review rescued filter',
    screen: 'review',
    drive: async (page) => {
      await open(page, '/#review');
      await page.locator('[data-f="rescued"]').click();
    },
  },
  { name: 'train', screen: 'train', drive: (page) => open(page, '/#train') },
  {
    name: 'train with Teleop expanded',
    screen: 'train',
    drive: async (page) => {
      await open(page, '/#train');
      await page.locator('[data-open="teleop"]').click();
    },
  },
  {
    name: 'train after pressing Train',
    screen: 'train',
    drive: async (page) => {
      await open(page, '/#train');
      await page.locator('#create').click();
    },
  },
  { name: 'results', screen: 'results', drive: (page) => open(page, '/#results') },
  {
    name: 'results with the Rules example selected',
    screen: 'results',
    drive: async (page) => {
      await open(page, '/#results');
      await page.locator('[data-xp="1"]').click();
    },
  },
  { name: 'account', screen: 'account', drive: (page) => open(page, '/#account') },
  {
    name: 'gate',
    screen: 'gate',
    drive: async (page) => {
      await page.context().clearCookies();
      await page.goto('/');
      await page.locator('form[action="/__login"]').waitFor();
    },
  },
];

export const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-');

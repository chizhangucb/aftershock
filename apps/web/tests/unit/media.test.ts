import { describe, expect, test } from 'vitest';
import { pickCameras } from '../../lib/ingest';

describe('which cameras Review plays', () => {
  test('the top camera is the large view wherever it sits in the list, and the wrist camera is the corner view', () => {
    expect(pickCameras(['side', 'top', 'wrist'])).toEqual({ top: 'top', pip: 'wrist' });
    expect(pickCameras(['side', 'top'])).toEqual({ top: 'top', pip: 'side' });
    expect(pickCameras(['observation.images.wrist', 'observation.images.top'])).toEqual({ top: 'observation.images.top', pip: 'observation.images.wrist' });
  });
  test('without a top camera the first one is large; a single camera has no corner view', () => {
    expect(pickCameras(['up', 'side'])).toEqual({ top: 'up', pip: 'side' });
    expect(pickCameras(['front', 'wrist', 'up'])).toEqual({ top: 'front', pip: 'wrist' });
    expect(pickCameras(['front'])).toEqual({ top: 'front', pip: null });
  });
});

export function isNearChatBottom(element, threshold = 56) {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= threshold;
}

export function createChatFollowController(history, indicator, threshold = 56) {
  let follow = true;
  const scrollLatest = () => {
    history.scrollTop = history.scrollHeight;
    follow = true;
    indicator.hidden = true;
  };
  const onScroll = () => {
    follow = isNearChatBottom(history, threshold);
    if (follow) indicator.hidden = true;
  };
  history.addEventListener("scroll", onScroll, { passive: true });
  indicator.addEventListener("click", scrollLatest);
  return {
    isFollowing: () => follow,
    afterRender({ force = false, hasNewContent = false } = {}) {
      if (force || follow) scrollLatest();
      else if (hasNewContent) indicator.hidden = false;
    },
    scrollLatest,
    destroy() { history.removeEventListener("scroll", onScroll); },
  };
}

export function simpleUsed(topSimpleUsed = 1): number {
  return topSimpleUsed;
}

export function simpleUnused(topSimpleUnused = 1): number {
  return topSimpleUnused;
}

export function destructuredUsed({ topDestructuredUsed = 1 }: { topDestructuredUsed?: number }): number {
  return topDestructuredUsed;
}

export function destructuredUnused({ topDestructuredUnused = 1 }: { topDestructuredUnused?: number }): number {
  return topDestructuredUnused;
}

export function simpleUsedParent(): number {
  const simpleUsedChild = (nestedSimpleUsed = 1): number => {
    return nestedSimpleUsed;
  };
  return simpleUsedChild();
}

export function simpleUnusedParent(): number {
  const simpleUnusedChild = (nestedSimpleUnused = 1): number => {
    return nestedSimpleUnused;
  };
  return simpleUnusedChild(2);
}

export function destructuredUsedParent(): number {
  function destructuredUsedChild({ nestedDestructuredUsed = 1 }: { nestedDestructuredUsed?: number }): number {
    return nestedDestructuredUsed;
  }
  return destructuredUsedChild({});
}

export function destructuredUnusedParent(): number {
  function destructuredUnusedChild({ nestedDestructuredUnused = 1 }: { nestedDestructuredUnused?: number }): number {
    return nestedDestructuredUnused;
  }
  return destructuredUnusedChild({ nestedDestructuredUnused: 2 });
}

export function destructuredInBody(options: { bodyUnused?: number }): number {
  const { bodyUnused = 1 } = options;
  return bodyUnused;
}

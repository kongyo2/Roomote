interface ParsedHost {
  portName: string;
  taskId: string | null;
  isValid: boolean;
}

interface ParsedNestedHost {
  outerTaskId: string | null;
  outerPortName: string;
  innerPrefix: string;
  isValid: boolean;
}

const TASK_ID_REGEX = /^[0-9a-z]{13}$/;

const PORT_NAME_REGEX = /^[a-z0-9-]+$/;

export function parseHost(host: string): ParsedHost {
  const invalid: ParsedHost = { portName: '', taskId: null, isValid: false };

  const dotIndex = host.indexOf('.');

  if (dotIndex === -1) {
    return invalid;
  }

  const subdomain = host.substring(0, dotIndex);

  const firstHyphen = subdomain.indexOf('-');

  if (firstHyphen >= 0) {
    const potentialTaskId = subdomain.substring(0, firstHyphen);
    const portName = subdomain.substring(firstHyphen + 1);

    if (TASK_ID_REGEX.test(potentialTaskId) && portName) {
      const normalizedPortName = portName.toLowerCase();

      if (PORT_NAME_REGEX.test(normalizedPortName)) {
        return {
          portName: normalizedPortName,
          taskId: potentialTaskId,
          isValid: true,
        };
      }
    }
  }

  return invalid;
}

export function parseHostWithSuffix(host: string, suffix: string): ParsedHost {
  const invalid: ParsedHost = {
    portName: '',
    taskId: null,
    isValid: false,
  };

  const dotIndex = host.indexOf('.');

  if (dotIndex === -1) {
    return invalid;
  }

  const subdomain = host.substring(0, dotIndex);
  const domain = host.substring(dotIndex);

  const expectedEnding = `-${suffix}`;

  if (!subdomain.endsWith(expectedEnding)) {
    return invalid;
  }

  const strippedSubdomain = subdomain.slice(0, -expectedEnding.length);

  if (!strippedSubdomain) {
    return invalid;
  }

  return parseHost(`${strippedSubdomain}${domain}`);
}

export function parseHostNested(host: string): ParsedNestedHost {
  const invalid: ParsedNestedHost = {
    outerTaskId: null,
    outerPortName: '',
    innerPrefix: '',
    isValid: false,
  };

  const dotIndex = host.indexOf('.');

  if (dotIndex === -1) {
    return invalid;
  }

  const subdomain = host.substring(0, dotIndex);
  const segments = subdomain.split('-');

  if (segments.length < 3) {
    return invalid;
  }

  let matchIndex = -1;

  for (let i = segments.length - 1; i >= 0; i--) {
    if (TASK_ID_REGEX.test(segments[i]!)) {
      matchIndex = i;
      break;
    }
  }

  if (matchIndex < 0) return invalid;

  if (matchIndex < 1) return invalid;

  const portSegments = segments.slice(matchIndex + 1);
  const outerPortName = portSegments.join('-').toLowerCase();

  if (!outerPortName || !PORT_NAME_REGEX.test(outerPortName)) return invalid;

  const innerPrefix = segments.slice(0, matchIndex).join('-');
  if (!innerPrefix) return invalid;

  return {
    outerTaskId: segments[matchIndex]!,
    outerPortName,
    innerPrefix,
    isValid: true,
  };
}

export function stripSuffixFromHost(host: string, suffix: string): string {
  const dotIndex = host.indexOf('.');

  if (dotIndex === -1) {
    return host;
  }

  const subdomain = host.substring(0, dotIndex);
  const domain = host.substring(dotIndex);
  const expectedEnding = `-${suffix}`;

  if (subdomain.endsWith(expectedEnding)) {
    return subdomain.slice(0, -expectedEnding.length) + domain;
  }

  return host;
}

export function parseHostForConfig(host: string, suffix?: string): ParsedHost {
  if (suffix) {
    return parseHostWithSuffix(host, suffix);
  }

  return parseHost(host);
}

import { useCallback, useEffect, useState } from 'react';
import { omit } from 'lodash';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { testLocalConnection } from '@hyperdx/common-utils/dist/clickhouse/browser';
import { Connection } from '@hyperdx/common-utils/dist/types';
import {
  Anchor,
  Box,
  Button,
  Flex,
  Group,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconHelpCircle, IconSettings } from '@tabler/icons-react';

import api from '@/api';
import {
  InputControlled,
  PasswordInputControlled,
  TextInputControlled,
} from '@/components/InputControlled';
import {
  IS_CLICKHOUSE_BUILD,
  IS_LOCAL_MODE,
  IS_PROMQL_ENABLED,
} from '@/config';
import {
  useCreateConnection,
  useDeleteConnection,
  useUpdateConnection,
} from '@/connection';
import { stripTrailingSlash } from '@/utils';
import { getApiErrorMessage } from '@/utils/apiErrors';

import ConfirmDeleteMenu from './ConfirmDeleteMenu';

enum TestConnectionState {
  Loading = 'loading',
  Valid = 'valid',
  Invalid = 'invalid',
}

const HOTDATA_DEFAULT_API_URL = 'https://api.hotdata.dev/v1';

function useTestConnection({ getValues }: { getValues: (name: any) => any }) {
  const testConnection = api.useTestConnection();
  const testHotdataConnection = api.useTestHotdataConnection();
  const [testConnectionState, setTestConnectionState] =
    useState<TestConnectionState | null>(null);

  const handleTestConnection = useCallback(async () => {
    const hostValue = getValues('host');
    const username = getValues('username');
    const password = getValues('password');
    const host = stripTrailingSlash(hostValue);

    if (testConnectionState) {
      return;
    }

    setTestConnectionState(TestConnectionState.Loading);

    if (getValues('backend') === 'hotdata') {
      try {
        const result = await testHotdataConnection.mutateAsync({
          host,
          password,
          hotdataWorkspaceId: getValues('hotdataWorkspaceId') ?? '',
          hotdataDatabaseId: getValues('hotdataDatabaseId') ?? '',
        });
        if (result.success) {
          setTestConnectionState(TestConnectionState.Valid);
        } else {
          setTestConnectionState(TestConnectionState.Invalid);
          notifications.show({
            color: 'red',
            message: result.error || 'Connection test failed',
            autoClose: 5000,
          });
        }
      } catch (error: any) {
        const body = await error.response?.json();
        setTestConnectionState(TestConnectionState.Invalid);
        notifications.show({
          color: 'red',
          message: body?.error ?? 'Failed to test connection',
          autoClose: 5000,
        });
      }
    } else if (IS_LOCAL_MODE) {
      try {
        const result = await testLocalConnection({ host, username, password });
        if (result) {
          setTestConnectionState(TestConnectionState.Valid);
        } else {
          setTestConnectionState(TestConnectionState.Invalid);
          notifications.show({
            color: 'red',
            message: 'Connection test failed',
            autoClose: 5000,
          });
        }
      } catch (e) {
        console.error(e);
        setTestConnectionState(TestConnectionState.Invalid);
        notifications.show({
          color: 'red',
          message: e.message,
          autoClose: 5000,
        });
      }
    } else {
      try {
        const result = await testConnection.mutateAsync({
          host,
          username,
          password,
        });
        if (result.success) {
          setTestConnectionState(TestConnectionState.Valid);
        } else {
          setTestConnectionState(TestConnectionState.Invalid);
          notifications.show({
            color: 'red',
            message: result.error || 'Connection test failed',
            autoClose: 5000,
          });
        }
      } catch (error: any) {
        const body = await error.response?.json();
        setTestConnectionState(TestConnectionState.Invalid);
        notifications.show({
          color: 'red',
          message: body?.error ?? 'Failed to test connection',
          autoClose: 5000,
        });
      }
    }

    setTimeout(() => {
      setTestConnectionState(null);
    }, 2000);
  }, [getValues, testConnection, testHotdataConnection, testConnectionState]);

  return {
    testConnectionState,
    handleTestConnection,
  };
}

export function ConnectionForm({
  connection,
  isNew,
  onSave,
  onClose,
  showCancelButton = false,
  showDeleteButton = false,
}: {
  connection: Connection;
  isNew: boolean;
  onSave?: () => void;
  onClose?: () => void;
  showCancelButton?: boolean;
  showDeleteButton?: boolean;
}) {
  const {
    control,
    handleSubmit,
    resetField,
    getValues,
    setValue,
    formState,
    trigger,
  } = useForm<Connection>({
    defaultValues: {
      id: connection.id,
      name: connection.name,
      host: connection.host ?? '',
      username: connection.username,
      password: connection.password,
      hyperdxSettingPrefix: connection.hyperdxSettingPrefix,
      isPrometheusEndpoint: connection.isPrometheusEndpoint,
      backend: connection.backend ?? 'clickhouse',
      hotdataWorkspaceId: connection.hotdataWorkspaceId ?? '',
      hotdataDatabaseId: connection.hotdataDatabaseId ?? '',
    },
  });

  const watchedHost = useWatch({ control, name: 'host' });
  const isHotdata = useWatch({ control, name: 'backend' }) === 'hotdata';
  const isPrometheusEndpoint = useWatch({
    control,
    name: 'isPrometheusEndpoint',
  });

  const createConnection = useCreateConnection();
  const updateConnection = useUpdateConnection();
  const deleteConnection = useDeleteConnection();

  const onSubmit = (data: Connection) => {
    const stripped = data.host ? stripTrailingSlash(data.host) : '';
    const normalizedData: Connection = isHotdata
      ? {
          ...data,
          host: stripped,
          username: '',
          hyperdxSettingPrefix: null,
          isPrometheusEndpoint: false,
        }
      : data.isPrometheusEndpoint
        ? {
            ...data,
            host: stripped,
            username: '',
            hyperdxSettingPrefix: null,
            backend: undefined,
            hotdataWorkspaceId: undefined,
            hotdataDatabaseId: undefined,
          }
        : {
            ...data,
            host: stripped,
            hyperdxSettingPrefix: data.hyperdxSettingPrefix || null,
            backend: undefined,
            hotdataWorkspaceId: undefined,
            hotdataDatabaseId: undefined,
          };

    if (isNew) {
      const connection = omit(normalizedData, ['id']);
      createConnection.mutate(
        { connection },
        {
          onSuccess: () => {
            notifications.show({
              color: 'green',
              message: 'Connection created successfully',
            });
            onSave?.();
          },
          onError: () => {
            notifications.show({
              color: 'red',
              message:
                'Error creating connection, please check the host and credentials and try again.',
              autoClose: 5000,
            });
          },
        },
      );
    } else {
      updateConnection.mutate(
        { connection: normalizedData, id: connection.id },
        {
          onSuccess: () => {
            notifications.show({
              color: 'green',
              message: 'Connection updated successfully',
            });
            onSave?.();
          },
          onError: async error => {
            notifications.show({
              color: 'red',
              message: await getApiErrorMessage(
                error,
                'Error updating connection, please check the host and credentials and try again.',
              ),
              autoClose: 5000,
            });
          },
        },
      );
    }
  };

  const [showUpdatePassword, setShowUpdatePassword] = useState(false);
  // The API rejects a host change that doesn't resend the password. Matches
  // the API's normalization; stripTrailingSlash throws on an empty host.
  const normalizeHost = (host?: string) => (host ?? '').replace(/\/+$/, '');
  const isHostChanged =
    !isNew && normalizeHost(watchedHost) !== normalizeHost(connection.host);
  const showPasswordInput = isNew || showUpdatePassword || isHostChanged;
  // Reverting the host hides the input; don't save a password typed into it.
  useEffect(() => {
    if (!showPasswordInput) {
      resetField('password');
    }
  }, [showPasswordInput, resetField]);
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);

  const { testConnectionState, handleTestConnection } = useTestConnection({
    getValues,
  });

  return (
    <form
      data-testid="connection-form"
      onSubmit={e => {
        e.preventDefault();
        handleSubmit(d => {
          onSubmit(d);
        })();
      }}
    >
      <Stack gap="md">
        {!IS_LOCAL_MODE && (
          <Box>
            <Text size="xs" mb="xs">
              Backend
            </Text>
            <Controller
              control={control}
              name="backend"
              render={({ field: { value, onChange } }) => (
                <SegmentedControl
                  data-testid="connection-backend-select"
                  value={value ?? 'clickhouse'}
                  // The stored password belongs to one service; switching an
                  // existing connection would send it to the other.
                  disabled={!isNew}
                  onChange={next => {
                    if (next === (value ?? 'clickhouse')) return;
                    onChange(next);
                    // Each backend has its own credentials and host: carry
                    // nothing over, so a ClickHouse password is never sent to
                    // Hotdata as an API key (or the reverse).
                    setValue('password', '');
                    setValue('username', connection.username ?? '');
                    setValue('hotdataWorkspaceId', '');
                    setValue('hotdataDatabaseId', '');
                    setValue('isPrometheusEndpoint', false);
                    setValue(
                      'host',
                      next === 'hotdata'
                        ? HOTDATA_DEFAULT_API_URL
                        : (connection.host ?? ''),
                    );
                  }}
                  data={[
                    { label: 'ClickHouse', value: 'clickhouse' },
                    { label: 'Hotdata', value: 'hotdata' },
                  ]}
                />
              )}
            />
          </Box>
        )}
        <Box>
          <Text size="xs" mb="xs">
            Connection Name
          </Text>
          <InputControlled
            data-testid="connection-name-input"
            name="name"
            control={control}
            placeholder="My Clickhouse Server"
            rules={{ required: 'Connection name is required' }}
          />
        </Box>
        <Box>
          <Group gap="xs" mb="xs">
            <Text size="xs">{isHotdata ? 'API URL' : 'Host'}</Text>
            <Tooltip
              label={
                isHotdata
                  ? 'Hotdata API URL, normally https://api.hotdata.dev/v1.'
                  : isPrometheusEndpoint
                    ? 'Prometheus-compatible API endpoint. PromQL queries are proxied to this URL.'
                    : 'ClickHouse HTTP endpoint URL.'
              }
              color="dark"
              c="white"
              multiline
              maw={400}
            >
              <IconHelpCircle size={16} className="cursor-pointer" />
            </Tooltip>
          </Group>
          <TextInputControlled
            data-testid="connection-host-input"
            name="host"
            control={control}
            placeholder={
              isHotdata
                ? HOTDATA_DEFAULT_API_URL
                : isPrometheusEndpoint
                  ? 'http://thanos-querier:10902'
                  : IS_CLICKHOUSE_BUILD
                    ? window.location.origin
                    : 'http://localhost:8123'
            }
            rules={{
              validate: value => {
                if (typeof value !== 'string' || !value) {
                  return 'Host is required';
                }
                if (isPrometheusEndpoint || isHotdata) {
                  try {
                    new URL(value);
                    return true;
                  } catch {
                    return 'Must be a valid URL';
                  }
                }
                return true;
              },
            }}
          />
        </Box>
        {isHotdata && (
          <>
            <Box>
              <Text size="xs" mb="xs">
                Workspace ID
              </Text>
              <InputControlled
                data-testid="connection-hotdata-workspace-input"
                name="hotdataWorkspaceId"
                control={control}
                placeholder="workxxxxxxxx"
                rules={{
                  // Checked at submit time: the field stays registered after
                  // switching back to ClickHouse and must not block that save.
                  validate: v =>
                    getValues('backend') !== 'hotdata' ||
                    !!v ||
                    'Workspace ID is required',
                }}
              />
            </Box>
            <Box>
              <Text size="xs" mb="xs">
                Database ID
              </Text>
              <InputControlled
                data-testid="connection-hotdata-database-input"
                name="hotdataDatabaseId"
                control={control}
                placeholder="dbidxxxxxxxx"
                rules={{
                  // Checked at submit time: the field stays registered after
                  // switching back to ClickHouse and must not block that save.
                  validate: v =>
                    getValues('backend') !== 'hotdata' ||
                    !!v ||
                    'Database ID is required',
                }}
              />
            </Box>
          </>
        )}
        {!isPrometheusEndpoint && (
          <>
            {!isHotdata && (
              <Box>
                <Text size="xs" mb="xs">
                  Username
                </Text>
                <InputControlled
                  data-testid="connection-username-input"
                  name="username"
                  control={control}
                  placeholder="Username (default: default)"
                />
              </Box>
            )}
            <Box>
              <Text size="xs" mb="xs">
                {isHotdata ? 'API Key' : 'Password'}
              </Text>
              {!showPasswordInput && (
                <Button
                  data-testid="update-password-button"
                  variant="secondary"
                  onClick={() => {
                    setShowUpdatePassword(true);
                  }}
                >
                  {isHotdata ? 'Update API Key' : 'Update Password'}
                </Button>
              )}
              {showPasswordInput && (
                <Flex align="center" gap="sm">
                  <PasswordInputControlled
                    data-testid="connection-password-input"
                    style={{ flexGrow: 1 }}
                    name="password"
                    control={control}
                    placeholder={
                      isHotdata
                        ? 'Hotdata API key'
                        : 'Password (default: blank)'
                    }
                    rules={{
                      validate: v =>
                        !(getValues('backend') === 'hotdata' && isNew) ||
                        !!v ||
                        'API key is required',
                    }}
                  />
                  {!isNew && !isHostChanged && (
                    <Button
                      data-testid="cancel-password-button"
                      variant="secondary"
                      onClick={() => {
                        setShowUpdatePassword(false);
                        resetField('password');
                      }}
                    >
                      Cancel
                    </Button>
                  )}
                </Flex>
              )}
              {isHostChanged && (
                <Text size="xs" c="dimmed" mt="xs">
                  Re-enter the {isHotdata ? 'API key' : 'password'} to move this
                  connection to a new host.
                </Text>
              )}
            </Box>
          </>
        )}
        <Box style={{ display: isHotdata ? 'none' : 'block' }}>
          {!showAdvancedSettings && (
            <Anchor
              underline="always"
              onClick={() => setShowAdvancedSettings(true)}
              size="xs"
            >
              <Group gap="xs">
                <IconSettings size={14} />
                Advanced Settings
              </Group>
            </Anchor>
          )}
          {showAdvancedSettings && (
            <Button
              onClick={() => setShowAdvancedSettings(false)}
              size="xs"
              variant="subtle"
            >
              Hide Advanced Settings
            </Button>
          )}
        </Box>
        <Box
          style={{
            display: showAdvancedSettings ? 'block' : 'none',
          }}
        >
          <Stack gap="md">
            {IS_PROMQL_ENABLED && !isHotdata && (
              <Box>
                <Controller
                  control={control}
                  name="isPrometheusEndpoint"
                  render={({ field: { value, onChange } }) => (
                    <Group gap="xs">
                      <Switch
                        data-testid="connection-prometheus-compatible-switch"
                        checked={!!value}
                        onChange={e => {
                          onChange(e.currentTarget.checked);
                          if (
                            formState.isSubmitted ||
                            formState.touchedFields.host
                          ) {
                            void trigger('host');
                          }
                        }}
                      />
                      <Text size="sm">Prometheus compatible</Text>
                      <Tooltip
                        label="Treat the Host as a Prometheus-compatible API endpoint (e.g. Thanos). PromQL queries are proxied here. ClickHouse-backed sources (logs, traces, OTel metrics) are not available on this connection."
                        color="dark"
                        c="white"
                        multiline
                        maw={400}
                      >
                        <IconHelpCircle size={16} className="cursor-pointer" />
                      </Tooltip>
                    </Group>
                  )}
                />
              </Box>
            )}
            {!isPrometheusEndpoint && !isHotdata && (
              <Box>
                <Group gap="xs" mb="xs">
                  <Text size="xs">Query Log Setting Prefix</Text>
                  <Tooltip
                    label="Tracks query origins by adding the current user's email to ClickHouse queries (as {prefix}_user in system.query_log). Requires 'custom_settings_prefixes' in your ClickHouse config.xml to include this exact value, otherwise queries will be rejected."
                    color="dark"
                    c="white"
                    multiline
                    maw={400}
                  >
                    <IconHelpCircle size={16} className="cursor-pointer" />
                  </Tooltip>
                </Group>
                <InputControlled
                  data-testid="connection-setting-prefix-input"
                  name="hyperdxSettingPrefix"
                  control={control}
                  placeholder="hyperdx"
                />
              </Box>
            )}
          </Stack>
        </Box>
        <Group justify="space-between">
          <Tooltip
            label={
              isPrometheusEndpoint
                ? 'Test Connection only verifies ClickHouse hosts; Prometheus-compatible endpoints have no equivalent probe.'
                : !watchedHost
                  ? isHotdata
                    ? 'Enter the Hotdata API URL to test the connection.'
                    : 'Enter a ClickHouse host to test the connection.'
                  : isHotdata
                    ? '🔒 API key re-entry required for security'
                    : '🔒 Password re-entry required for security'
            }
            position="right"
            disabled={isNew && !!watchedHost && !isPrometheusEndpoint}
            withArrow
          >
            <Button
              disabled={
                !formState.isValid ||
                !watchedHost ||
                isPrometheusEndpoint ||
                // The stored key is never sent back to the browser.
                (isHotdata && !showPasswordInput)
              }
              variant={
                testConnectionState === TestConnectionState.Invalid
                  ? 'danger'
                  : 'secondary'
              }
              type="button"
              onClick={handleTestConnection}
              loading={testConnectionState === TestConnectionState.Loading}
            >
              {testConnectionState === TestConnectionState.Valid ? (
                <>Connection successful</>
              ) : testConnectionState === TestConnectionState.Invalid ? (
                <>Unable to connect</>
              ) : (
                'Test Connection'
              )}
            </Button>
          </Tooltip>
          <Group gap="xs">
            {onClose && showCancelButton && (
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
            )}
            {!isNew && showDeleteButton !== false && (
              <ConfirmDeleteMenu
                onDelete={() =>
                  deleteConnection.mutate(
                    { id: connection.id },
                    {
                      onSuccess: () => {
                        onClose?.();
                      },
                    },
                  )
                }
              />
            )}
            <Button
              data-testid="connection-save-button"
              variant="primary"
              type="submit"
              loading={
                isNew ? createConnection.isPending : updateConnection.isPending
              }
            >
              {isNew ? 'Create' : 'Save'} Connection
            </Button>
          </Group>
        </Group>
      </Stack>
    </form>
  );
}

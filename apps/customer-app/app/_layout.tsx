import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerTitleAlign: 'center' }}>
        <Stack.Screen name="index" options={{ title: 'ארגמן' }} />
        <Stack.Screen name="sign-in" options={{ title: 'כניסה', headerShown: false }} />
      </Stack>
    </SafeAreaProvider>
  );
}

import { SearchPage, searchMetadata, type SearchParams } from "@/components/pages/SearchPage";

type Props = { searchParams: SearchParams };

export function generateMetadata({ searchParams }: Props) {
  return searchMetadata("en", searchParams);
}

export default function Page({ searchParams }: Props) {
  return (
    <div lang="en">
      <SearchPage searchParams={searchParams} locale="en" />
    </div>
  );
}
